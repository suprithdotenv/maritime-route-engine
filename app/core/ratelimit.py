"""In-process sliding-window rate limiting (per client IP).

The client IP is `request.client.host`. Behind a reverse proxy that is the proxy's address unless uvicorn runs
with `--proxy-headers` and `--forwarded-allow-ips` set to the proxy's address (the Docker image does this via
FORWARDED_ALLOW_IPS); never trust forwarded headers from arbitrary clients, or limits become spoofable.

Limits are per process. With one API instance (the supported deployment, see docs/ARCHITECTURE.md) that is
the whole service; with several instances each enforces its own window.
"""
from __future__ import annotations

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
