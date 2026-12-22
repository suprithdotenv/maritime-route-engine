"""Process-wide engine lifecycle state, reported by the readiness endpoint and in logs."""
from __future__ import annotations

import threading
import time
from typing import Optional


class EngineStatus:
    """state: starting → loading → ready | failed. `reason_code` is a stable public code; details stay in logs."""

    def __init__(self):
        self._lock = threading.Lock()
        self.state = "starting"
        self.reason_code: Optional[str] = None
        self.started_at = time.monotonic()
        self.ready_after_s: Optional[float] = None

    def set(self, state: str, reason_code: Optional[str] = None) -> None:
        with self._lock:
            self.state = state
            self.reason_code = reason_code
            if state == "ready":
                self.ready_after_s = round(time.monotonic() - self.started_at, 1)

    @property
    def uptime_s(self) -> float:
        return time.monotonic() - self.started_at


engine_status = EngineStatus()
