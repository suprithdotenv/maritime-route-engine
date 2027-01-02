"""HTTP clients for the route engine and the ML service (docs/API_CONTRACTS.md, sections 2 and 3)."""
import contextvars
import logging
import time
from datetime import datetime

import httpx

from .common import ApiError, iso

log = logging.getLogger("platform.clients")
request_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)
MAX_ATTEMPTS, MAX_WAIT_S = 3, 15
CORE = ["wave_height", "wave_direction", "wave_period", "current_speed", "current_direction", "wind_speed_10m",
        "wind_direction_10m"]
EXTENDED = ["wind_gusts_10m", "visibility"]


class Unavailable(Exception):
    """The service gave no usable answer."""


def _busy(r: httpx.Response) -> bool:
    # A 503 without Retry-After is a lasting condition (data not loadable, compute budget exceeded).
    return r.status_code == 429 or (r.status_code == 503 and "retry-after" in r.headers)


def _retry_after(r: httpx.Response, default: int) -> int:
    try:
        return max(1, int(r.headers["retry-after"]))
    except (KeyError, ValueError):
        return default


class _Service:
    def __init__(self, base_url: str, transport: httpx.BaseTransport | None = None):
        self.http = httpx.Client(base_url=base_url, transport=transport, follow_redirects=False)

    def _post(self, path: str, body: dict, timeout_s: float, window_s: float, headers: dict | None = None):
        """Retries refused connections, 429 and busy 503 answers, waiting as Retry-After asks (at most 15 s). No retry
        starts later than `window_s`; read timeouts are never retried, as the service may still be working."""
        headers = dict(headers or {})
        if rid := request_id.get():
            headers["X-Request-ID"] = rid
        deadline = time.monotonic() + window_s
        for attempt in range(1, MAX_ATTEMPTS + 1):
            r = error = None
            try:
                r = self.http.post(path, json=body, headers=headers, timeout=httpx.Timeout(timeout_s, connect=3))
                if not _busy(r):
                    return r
                wait = _retry_after(r, 2 * attempt)
            except (httpx.ConnectError, httpx.ConnectTimeout) as e:
                error, wait = e, 1
            except httpx.HTTPError as e:
                raise Unavailable(type(e).__name__) from e
            if attempt == MAX_ATTEMPTS or wait > MAX_WAIT_S or time.monotonic() + wait > deadline:
                if r is not None:
                    return r
                raise Unavailable(type(error).__name__) from error
            time.sleep(wait)

    def _health(self, path: str) -> tuple[str, str]:
        try:
            ok = self.http.get(path, timeout=4).status_code == 200
        except httpx.HTTPError:
            return "DOWN", "No connection"
        return ("UP", "Ready") if ok else ("DEGRADED", "Running but not ready")


def _json(r: httpx.Response) -> dict:
    try:
        data = r.json()
    except ValueError as e:
        raise Unavailable("not JSON") from e
    if r.status_code != 200 or not isinstance(data, dict):
        raise Unavailable(f"HTTP {r.status_code}")
    return data


class RouteEngine(_Service):
    def candidates(self, origin: list[float], destination: list[float], client_ip: str | None) -> dict:
        down = ApiError(503, "ROUTE_ENGINE_UNAVAILABLE",
                        "The route engine cannot be reached, so no plan can be made right now.", retry_after=30)
        body = {"origin": {"lon": origin[0], "lat": origin[1]},
                "destination": {"lon": destination[0], "lat": destination[1]}, "max_alternatives": 3, "persist": False}
        try:
            r = self._post("/api/v1/routes/candidates", body, 140, 25, _forwarded(client_ip))
        except Unavailable as e:
            log.warning("Route engine call failed: %s", e)
            raise down from e
        if r.status_code != 200:
            raise _translate(r, down)
        try:
            data = _json(r)
        except Unavailable:
            raise down from None
        if data.get("status") != "ok" or not data.get("candidates"):
            raise ApiError(422, "NO_FEASIBLE_ROUTE",
                           data.get("message") or "No navigable route was found between these points.",
                           {"reasonCode": data.get("reason_code")})
        return data

    def conditions(self, coordinates, departure: datetime, speed_kn: float, client_ip: str | None) -> dict:
        """Conditions along a route. Raises Unavailable."""
        for variables in (CORE + EXTENDED, CORE):
            r = self._post("/api/v1/environment/route-conditions",
                           {"coordinates": coordinates, "departure_time": iso(departure), "speed_kn": speed_kn,
                            "variables": variables, "step_km": 100}, 60, 20, _forwarded(client_ip))
            # An engine release without the newer variables rejects the whole request: ask again without them.
            if r.status_code != 422 or "Unsupported variables" not in r.text:
                break
        data = _json(r)
        if not all(isinstance(data.get(k), t) for k, t in (("provider", dict), ("samples", list), ("values", list))):
            raise Unavailable("incomplete conditions response")
        return data

    def health(self):
        return self._health("/api/v1/health")

    def weather_provider(self) -> dict | None:
        try:
            return self.http.get("/api/v1/environment/providers", timeout=4).json()["providers"][0]
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
            return None


class MlService(_Service):
    def predict(self, body: dict) -> dict:
        return _json(self._post("/v1/predict", body, 20, 5))

    def health(self):
        return self._health("/v1/health")


def _forwarded(client_ip: str | None) -> dict:
    return {"X-Forwarded-For": client_ip} if client_ip else {}       # the engine limits each end user fairly


def _translate(r: httpx.Response, down: ApiError) -> ApiError:
    try:
        error = r.json()["error"]
        code, message = str(error.get("code", "")), str(error.get("message", ""))
    except (ValueError, KeyError, TypeError, AttributeError):
        code = message = ""
    log.warning("Route engine answered %s %s", r.status_code, code)
    if _busy(r):
        wait = _retry_after(r, 5)
        return ApiError(503, "ROUTE_ENGINE_BUSY", f"The route engine is busy. Try again in {wait} seconds.",
                        {"retryAfterS": wait}, wait)
    if r.status_code in (400, 422):
        return ApiError(400, "VALIDATION_ERROR", message or "The route engine rejected the origin or destination.",
                        {"reasonCode": code})
    if code == "ROUTE_TIMEOUT":
        return ApiError(503, "ROUTE_ENGINE_UNAVAILABLE", message, {"reasonCode": code})
    return down
