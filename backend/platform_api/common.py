"""Errors, JSON conventions, limits and small helpers shared by every module."""
import ipaddress
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None = None,
                 retry_after: int | None = None):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message
        self.details, self.retry_after = details or {}, retry_after


def not_found(what: str) -> ApiError:
    return ApiError(404, "NOT_FOUND", f"{what} not found.")


def invalid(field: str, message: str) -> ApiError:
    return ApiError(400, "VALIDATION_ERROR", f"{field} {message}.", {"fields": {field: message}})


def invalid_state(message: str, **details) -> ApiError:
    return ApiError(409, "INVALID_STATE", message, details)


def rate_limited(message: str, retry_after: int) -> ApiError:
    return ApiError(429, "RATE_LIMITED", message, {"retryAfterS": retry_after}, retry_after)


def unauthenticated(message: str = "Sign in to continue.") -> ApiError:
    return ApiError(401, "UNAUTHENTICATED", message)


class Body(BaseModel):
    """Request body: camelCase on the wire, unknown fields rejected, no NaN or infinity."""
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid", allow_inf_nan=False,
                              str_strip_whitespace=True)

    @model_validator(mode="before")
    @classmethod
    def _storable_text(cls, data):
        for k, v in data.items() if isinstance(data, dict) else ():
            if isinstance(v, str) and ("\x00" in v or any("\ud800" <= c <= "\udfff" for c in v)):
                raise ValueError(f"{k} contains characters that are not allowed")
        return data


def _utc(v: datetime) -> datetime:
    if v.tzinfo is None:
        raise ValueError("must include a time zone, for example 2027-01-02T06:00:00Z")
    try:
        return v.astimezone(timezone.utc)
    except OverflowError:
        raise ValueError("is out of range") from None


UtcTime = Annotated[datetime, AfterValidator(_utc)]


class Priorities(Body):
    safety: int = Field(ge=0, le=100)
    fuel: int = Field(ge=0, le=100)
    time: int = Field(ge=0, le=100)
    cost: int = Field(ge=0, le=100)

    def model_post_init(self, _ctx):
        if self.safety + self.fuel + self.time + self.cost == 0:
            raise ValueError("at least one priority must be above 0")


DEFAULT_PRIORITIES = {"safety": 50, "fuel": 20, "time": 15, "cost": 15}


def now() -> datetime:
    t = datetime.now(timezone.utc)
    return t.replace(microsecond=t.microsecond // 1000 * 1000)


def iso(t: datetime | None) -> str | None:
    return None if t is None else t.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse(t: str) -> datetime:
    return datetime.fromisoformat(t.replace("Z", "+00:00"))


def after(start: datetime, hours: float) -> datetime:
    return start + timedelta(seconds=round(hours * 3600))


def new_id() -> str:
    return str(uuid.uuid4())


def source(kind: str, provider: str, status: str, retrieved_at=None, coverage=None, attribution=None, note=None) -> dict:
    return {"kind": kind, "provider": provider, "status": status, "retrievedAt": iso(retrieved_at), "validUntil": None,
            "coverage": coverage, "attribution": attribution, "note": note}


class SlidingWindow:
    """At most `limit` hits per key and window, in this process."""

    def __init__(self, limit: int, window_s: float, max_keys: int = 50_000):
        self.limit, self.window, self.max_keys = limit, window_s, max_keys
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str, message: str) -> None:
        t = time.monotonic()
        with self._lock:
            if key not in self._hits and len(self._hits) >= self.max_keys:
                self._hits = {k: d for k, d in self._hits.items() if d and t - d[-1] < self.window}
                if len(self._hits) >= self.max_keys:
                    raise rate_limited(message, 30)       # table full of active clients: fail closed
            hits = self._hits.setdefault(key, deque())
            while hits and t - hits[0] >= self.window:
                hits.popleft()
            if len(hits) >= self.limit:
                raise rate_limited(message, max(1, int(self.window - (t - hits[0])) + 1))
            hits.append(t)

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)


class ComputeGuard:
    """Route calculations: one at a time per user, a rate per user, and a cap for the whole process."""

    def __init__(self, per_minute: int, max_concurrent: int):
        self._limiter = SlidingWindow(per_minute, 60)
        self._running: set[str] = set()
        self._lock = threading.Lock()
        self._max = max_concurrent

    @contextmanager
    def slot(self, user: str):
        with self._lock:
            if user in self._running:
                raise rate_limited("Another calculation of yours is still running. Wait for it to finish.", 5)
            if len(self._running) >= self._max:
                raise rate_limited("Many routes are being calculated right now. Try again shortly.", 15)
            self._running.add(user)
        try:
            self._limiter.check(user, "Too many route calculations. Try again shortly.")
            yield
        finally:
            with self._lock:
                self._running.discard(user)


def ip_key(ip: str) -> str:
    """One IPv6 subscriber usually holds a whole /64, so per-address limits would be trivial to rotate around."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if a.version == 6 and a.ipv4_mapped is None:
        return str(ipaddress.ip_network((a, 64), strict=False))
    return str(a.ipv4_mapped or a) if a.version == 6 else str(a)
