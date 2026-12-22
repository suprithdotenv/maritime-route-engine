"""In-process sliding-window rate limiting (per client IP).

The client IP is `request.client.host`. Behind a reverse proxy that is the proxy's address unless uvicorn runs
with `--proxy-headers` and `--forwarded-allow-ips` set to the proxy's address (the Docker image does this via
FORWARDED_ALLOW_IPS); never trust forwarded headers from arbitrary clients, or limits become spoofable.

Limits are per process. With one API instance (the supported deployment, see docs/ARCHITECTURE.md) that is
the whole service; with several instances each enforces its own window.
"""
from __future__ import annotations

import math
import threading
import time
from collections import deque
from typing import Callable, Deque, Dict, Optional, Tuple


class RateLimitExceeded(Exception):
    def __init__(self, scope: str, limit: int, retry_after_s: int):
        super().__init__(f"Rate limit exceeded for {scope}: {limit} requests per minute.")
        self.scope = scope
        self.limit = limit
        self.retry_after_s = retry_after_s


class SlidingWindowLimiter:
    WINDOW_S = 60.0

    def __init__(self, scope: str, limit_fn: Callable[[], int], max_keys: int = 100_000):
        self.scope = scope
        self._limit_fn = limit_fn
        self._hits: Dict[str, Deque[float]] = {}
        self._lock = threading.Lock()
        self._max_keys = max_keys
        self._last_sweep = time.monotonic()

    def _sweep(self, now: float) -> None:
        """Drop clients with no hit inside the window, so the table cannot grow without bound."""
        stale = [k for k, q in self._hits.items() if not q or now - q[-1] > self.WINDOW_S]
        for k in stale:
            del self._hits[k]
        self._last_sweep = now

    def hit(self, key: str, now: Optional[float] = None) -> Tuple[bool, int]:
        """Record a request; returns (allowed, retry_after_s)."""
        limit = self._limit_fn()
        if limit <= 0:
            return True, 0
        now = time.monotonic() if now is None else now
        with self._lock:
            if now - self._last_sweep > self.WINDOW_S or len(self._hits) > self._max_keys:
                self._sweep(now)
            q = self._hits.get(key)
            if q is None:
                if len(self._hits) >= self._max_keys:
                    self._sweep(now)
                if len(self._hits) >= self._max_keys:
                    # Table full of active clients (likely a distributed flood): fail closed for new keys.
                    return False, int(self.WINDOW_S)
                q = self._hits[key] = deque()
            while q and now - q[0] > self.WINDOW_S:
                q.popleft()
            if len(q) >= limit:
                return False, int(self.WINDOW_S - (now - q[0])) + 1
            q.append(now)
            return True, 0

    def check(self, key: str) -> None:
        ok, retry = self.hit(key)
        if not ok:
            raise RateLimitExceeded(self.scope, self._limit_fn(), retry)

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()

    @property
    def tracked_clients(self) -> int:
        return len(self._hits)


class ClientComputeQuota:
    """Fair share of the (single, serialised) routing engine per client.

    Request-count limits do not bound cost: one request can hold the engine for the whole compute budget.
    This tracks, per client key, (a) computations in flight or queued — at most `max_concurrent` — and
    (b) compute seconds actually used in a sliding window — at most `seconds_fn()` per `window_s`.
    A client over either limit is rejected before it queues, so it cannot starve other clients.
    """

    def __init__(self, seconds_fn: Callable[[], float], concurrent_fn: Callable[[], int],
                 window_s: float = 600.0, max_keys: int = 100_000):
        self.seconds_fn = seconds_fn
        self.concurrent_fn = concurrent_fn
        self.window_s = window_s
        self.max_keys = max_keys
        self._lock = threading.Lock()
        self._in_flight: Dict[str, int] = {}
        self._used: Dict[str, Deque[Tuple[float, float]]] = {}

    def _usage(self, key: str, now: float) -> float:
        q = self._used.get(key)
        if not q:
            return 0.0
        while q and q[0][0] <= now - self.window_s:
            q.popleft()
        if not q:
            del self._used[key]
            return 0.0
        return sum(s for _, s in q)

    def acquire(self, key: str, now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        quota, concurrent = self.seconds_fn(), self.concurrent_fn()
        with self._lock:
            if concurrent > 0 and self._in_flight.get(key, 0) >= concurrent:
                raise RateLimitExceeded("route concurrency", concurrent, 5)
            if quota > 0:
                used = self._usage(key, now)
                if used >= quota:
                    q = self._used[key]
                    # Wait until enough old usage leaves the window to fall back under the quota.
                    excess, retry = used - quota, self.window_s
                    for t, s in q:
                        excess -= s
                        if excess < 0:
                            retry = t + self.window_s - now
                            break
                    raise RateLimitExceeded("route compute time", int(quota), max(1, int(math.ceil(retry))))
            if len(self._used) >= self.max_keys:
                for k in list(self._used):
                    self._usage(k, now)
            self._in_flight[key] = self._in_flight.get(key, 0) + 1

    def release(self, key: str, seconds: float, now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        with self._lock:
            n = self._in_flight.get(key, 0) - 1
            if n > 0:
                self._in_flight[key] = n
            else:
                self._in_flight.pop(key, None)
            if seconds > 0 and (key in self._used or len(self._used) < self.max_keys):
                self._used.setdefault(key, deque()).append((now, seconds))

    def clear(self) -> None:
        with self._lock:
            self._in_flight.clear()
            self._used.clear()
