"""Open-Meteo adapter (marine + forecast APIs).

Licensing (checked 2026-12-11, see docs/providers.md): data is CC BY 4.0 (attribution required). The free
endpoints are for NON-COMMERCIAL use only; commercial use requires a paid subscription and an API key, served
from `customer-` prefixed hosts. The adapter is therefore DISABLED unless explicitly configured:

  VOYAGEIQ_OPEN_METEO_MODE = disabled (default) | non_commercial | commercial
  VOYAGEIQ_OPEN_METEO_API_KEY = <key>   (required for commercial; never logged)

Failure behaviour: timeouts and 5xx are retried with exponential backoff; on final failure every requested value
is returned with quality="error" and value=None. Null values and times outside the forecast horizon are returned
as quality="missing". Values are never replaced with zero.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime, timezone
from typing import Dict, List, Optional, Sequence, Tuple

import httpx

from app.environment.models import VARIABLES, ConditionValue, ProviderStatus, RouteSample

logger = logging.getLogger(__name__)
# httpx/httpcore log full request URLs at INFO; commercial requests carry `apikey` in the query (QA-004).
for _name in ("httpx", "httpcore"):
    logging.getLogger(_name).setLevel(logging.WARNING)

# canonical variable -> (api, open-meteo hourly variable, unit conversion factor to SI)
_MAP = {
    "wave_height": ("marine", "wave_height", 1.0),
    "wave_direction": ("marine", "wave_direction", 1.0),
    "wave_period": ("marine", "wave_period", 1.0),
    "current_speed": ("marine", "ocean_current_velocity", 1.0 / 3.6),   # requested in km/h → m/s
    "current_direction": ("marine", "ocean_current_direction", 1.0),
    "wind_speed_10m": ("forecast", "wind_speed_10m", 1.0),             # requested in m/s
    "wind_direction_10m": ("forecast", "wind_direction_10m", 1.0),
    "wind_gusts_10m": ("forecast", "wind_gusts_10m", 1.0),             # follows wind_speed_unit (m/s)
    "visibility": ("forecast", "visibility", 1.0),
}
_HOSTS = {
    "non_commercial": {"marine": "https://marine-api.open-meteo.com/v1/marine",
                       "forecast": "https://api.open-meteo.com/v1/forecast"},
    "commercial": {"marine": "https://customer-marine-api.open-meteo.com/v1/marine",
                   "forecast": "https://customer-api.open-meteo.com/v1/forecast"},
}
BATCH = 50          # locations per request
CACHE_TTL_S = 1800  # forecasts update hourly; 30 min cache bounds staleness


class OpenMeteoProvider:
    name = "open-meteo"

    def __init__(self, mode: Optional[str] = None, api_key: Optional[str] = None,
                 client: Optional[httpx.Client] = None, timeout_s: float = 15.0, retries: int = 2):
        self.mode = (mode or os.environ.get("VOYAGEIQ_OPEN_METEO_MODE", "disabled")).strip().lower()
        self._api_key = api_key if api_key is not None else os.environ.get("VOYAGEIQ_OPEN_METEO_API_KEY")
        self.client = client or httpx.Client(timeout=timeout_s, headers={"User-Agent": "VoyageIQ/1.0"})
        self.retries = retries
        self._cache: Dict[Tuple, Tuple[float, dict]] = {}
        self._lock = threading.Lock()

    # -------------------------------------------------------------- status
    @property
    def configured(self) -> bool:
        if self.mode == "non_commercial":
            return True
        return self.mode == "commercial" and bool(self._api_key)

    def status(self) -> ProviderStatus:
        notes = []
        if self.mode == "disabled":
            notes.append("Disabled. Set VOYAGEIQ_OPEN_METEO_MODE=non_commercial (non-commercial use only) or "
                         "commercial (+ VOYAGEIQ_OPEN_METEO_API_KEY).")
        elif self.mode == "commercial" and not self._api_key:
            notes.append("Commercial mode requires VOYAGEIQ_OPEN_METEO_API_KEY.")
        elif self.mode not in ("non_commercial", "commercial"):
            notes.append(f"Unknown mode '{self.mode}'.")
        return ProviderStatus(
            name=self.name, configured=self.configured, licence="CC BY 4.0 (data)",
            commercial_use="Requires paid subscription + API key; free endpoints are non-commercial only.",
            attribution="Weather data by Open-Meteo.com (CC BY 4.0)", notes=notes)

    # --------------------------------------------------------------- fetch
    def fetch(self, samples: Sequence[RouteSample], variables: Sequence[str]) -> List[ConditionValue]:
        now = datetime.now(timezone.utc)
        unknown = [v for v in variables if v not in _MAP]
        if unknown:
            raise ValueError(f"Unsupported variables: {unknown}")
        if not self.configured:
            return [self._blank(s, v, now, "not_configured", "Open-Meteo provider is not configured.")
                    for s in samples for v in variables]
        out: List[ConditionValue] = []
        for api in ("marine", "forecast"):
            vars_api = [v for v in variables if _MAP[v][0] == api]
            if not vars_api:
                continue
            for i in range(0, len(samples), BATCH):
                out.extend(self._fetch_batch(api, samples[i:i + BATCH], vars_api, now))
        return out

    def _blank(self, s: RouteSample, var: str, now: datetime, quality: str, note: str) -> ConditionValue:
        api = _MAP[var][0]
        return ConditionValue(sample_index=s.index, lon=s.lon, lat=s.lat, valid_time=s.eta, variable=var,
                              value=None, units=VARIABLES[var]["units"], provider=self.name,
                              product=f"open-meteo/{api}", retrieved_at=now, quality=quality, note=note)

    def _params(self, api: str, samples: Sequence[RouteSample], vars_api: Sequence[str]) -> dict:
        p = {
            "latitude": ",".join(f"{s.lat:.4f}" for s in samples),
            "longitude": ",".join(f"{s.lon:.4f}" for s in samples),
            "hourly": ",".join(_MAP[v][1] for v in vars_api),
            "timezone": "GMT",
            "forecast_days": 16 if api == "forecast" else 8,
            "past_days": 1,
        }
        if api == "marine":
            p["length_unit"] = "metric"
            p["current_velocity_unit"] = "kmh"
        else:
            p["wind_speed_unit"] = "ms"
        if self.mode == "commercial":
            p["apikey"] = self._api_key
        return p

    def _get(self, url: str, params: dict) -> dict:
        key = (url, tuple(sorted((k, v) for k, v in params.items() if k != "apikey")))
        with self._lock:
            hit = self._cache.get(key)
            if hit and time.time() - hit[0] < CACHE_TTL_S:
                return hit[1]
        last_err: Optional[Exception] = None
        for attempt in range(self.retries + 1):
            try:
                r = self.client.get(url, params=params)
                if r.status_code >= 500 or r.status_code == 429:
                    raise httpx.HTTPStatusError(f"HTTP {r.status_code}", request=r.request, response=r)
                r.raise_for_status()
                data = r.json()
                with self._lock:
                    self._cache[key] = (time.time(), data)
                return data
            except (httpx.TransportError, httpx.HTTPStatusError, ValueError) as e:
                last_err = e
                status = getattr(getattr(e, "response", None), "status_code", None)
                if status is not None and 400 <= status < 500 and status != 429:
                    break  # client errors are not retried
                time.sleep(min(4.0, 0.5 * 2 ** attempt))
        raise RuntimeError(f"Open-Meteo request failed: {type(last_err).__name__}")

    def _fetch_batch(self, api, samples, vars_api, now) -> List[ConditionValue]:
        url = _HOSTS[self.mode][api]
        try:
            data = self._get(url, self._params(api, samples, vars_api))
        except Exception as e:
            logger.warning("open-meteo %s batch failed: %s", api, e)
            return [self._blank(s, v, now, "error", "Provider request failed after retries.")
                    for s in samples for v in vars_api]
        locs = data if isinstance(data, list) else [data]
        if len(locs) != len(samples):
            return [self._blank(s, v, now, "error", "Malformed provider response (location count mismatch).")
                    for s in samples for v in vars_api]
        out = []
        for s, loc in zip(samples, locs):
            hourly = (loc or {}).get("hourly") or {}
            times = hourly.get("time") or []
            idx, note = _nearest_hour(times, s.eta)
            for v in vars_api:
                series = hourly.get(_MAP[v][1])
                if idx is None or not isinstance(series, list) or idx >= len(series):
                    out.append(self._blank(s, v, now, "missing", note or "Variable not returned for this location."))
                    continue
                raw = series[idx]
                if raw is None:
                    out.append(self._blank(s, v, now, "missing", "Provider returned null (e.g. no model coverage)."))
                    continue
                cv = self._blank(s, v, now, "ok", f"nearest hourly value {times[idx]}Z")
                cv.value = round(float(raw) * _MAP[v][2], 4)
                cv.valid_time = _parse(times[idx])
                out.append(cv)
        return out


def _parse(t: str) -> datetime:
    return datetime.fromisoformat(t).replace(tzinfo=timezone.utc)


def _nearest_hour(times: List[str], eta: datetime):
    if not times:
        return None, "No time series returned."
    eta = eta.astimezone(timezone.utc) if eta.tzinfo else eta.replace(tzinfo=timezone.utc)
    first, last = _parse(times[0]), _parse(times[-1])
    if eta < first or eta > last:
        return None, f"Sample time {eta.isoformat()} is outside the provider horizon ({times[0]}..{times[-1]})."
    idx = int(round((eta - first).total_seconds() / 3600.0))
    return min(max(idx, 0), len(times) - 1), ""
