"""Admission control for route computations.

Why a gate: the spatial index shares *prepared* GEOS geometries between requests. GEOS prepared geometries are
not safe for concurrent use: concurrent predicate calls crash the whole process with a segmentation fault
(reproduced in tests/unit/test_concurrency.py and docs/PRODUCTION_READINESS_AUDIT.md, PRA-001). Every
computation that touches the shared index therefore runs under one process-wide gate.

The gate is re-entrant (a reroute calls the candidate generator), bounds the number of *waiting* requests so
the web server's thread pool is never exhausted by queued work, and gives up after a timeout. Callers that are
turned away get `EngineBusy`, which the API maps to HTTP 503 with a Retry-After header.

`ComputeBudget` is a cooperative deadline: long computations check it between expensive steps and stop with
`BudgetExceeded`, so one pathological request cannot hold the gate indefinitely.
"""
from __future__ import annotations

import logging
import threading
import time
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator, List, Optional

# Per-request accumulator of seconds spent holding the gate (set by the API's fair-share dependency; the
# endpoint's worker thread inherits the request context, so the gate can add to the same list).
compute_meter: ContextVar[Optional[List[float]]] = ContextVar("compute_meter", default=None)


class EngineBusy(Exception):
    def __init__(self, message: str, retry_after_s: int):
        super().__init__(message)
        self.retry_after_s = retry_after_s


class BudgetExceeded(Exception):
    def __init__(self, stage: str, budget_s: float):
        super().__init__(f"Route computation exceeded its {budget_s:.0f} s budget during {stage}.")
        self.stage = stage
        self.budget_s = budget_s


class ComputeGate:
    def __init__(self, max_waiting: int = 8, wait_timeout_s: float = 30.0):
        self.max_waiting = max_waiting
        self.wait_timeout_s = wait_timeout_s
        self._lock = threading.Lock()
        self._state = threading.Lock()
        self._waiting = 0
        self._busy = False
        self._local = threading.local()
        self._exit_hooks: list = []
        self.stats = {"admitted": 0, "rejected_queue_full": 0, "rejected_timeout": 0}

    @property
    def waiting(self) -> int:
        return self._waiting

    @property
    def busy(self) -> bool:
        return self._busy

    def _retry_after(self) -> int:
        return max(1, int(self.wait_timeout_s // 3))

    def add_exit_hook(self, hook) -> None:
        """Run `hook()` after every outermost computation, while the gate is still held."""
        if hook not in self._exit_hooks:
            self._exit_hooks.append(hook)

    @contextmanager
    def slot(self) -> Iterator[None]:
        depth = getattr(self._local, "depth", 0)
        if depth:                                   # re-entrant call from the thread that holds the gate
            self._local.depth = depth + 1
            try:
                yield
            finally:
                self._local.depth -= 1
            return
        acquired = self._lock.acquire(blocking=False)
        if not acquired:
            with self._state:
                if self._waiting >= self.max_waiting:
                    self.stats["rejected_queue_full"] += 1
                    raise EngineBusy("The routing engine is busy with other requests. Please retry shortly.",
                                     retry_after_s=self._retry_after())
                self._waiting += 1
            try:
                acquired = self._lock.acquire(timeout=self.wait_timeout_s)
            finally:
                with self._state:
                    self._waiting -= 1
            if not acquired:
                self.stats["rejected_timeout"] += 1
                raise EngineBusy("Timed out waiting for the routing engine; it is busy with other requests.",
                                 retry_after_s=self._retry_after())
        self.stats["admitted"] += 1
        self._busy = True
        self._local.depth = 1
        t0 = time.monotonic()
        try:
            yield
        finally:
            meter = compute_meter.get()
            if meter is not None:
                meter.append(time.monotonic() - t0)
            for hook in self._exit_hooks:           # maintenance that needs exclusive access (still holding)
                try:
                    hook()
                except Exception:                    # never let maintenance fail a request
                    logging.getLogger(__name__).exception("Compute gate exit hook failed")
            self._local.depth = 0
            self._busy = False
            self._lock.release()


class SubBudgetExceeded(Exception):
    """A sub-step ran out of its own time limit while the request still has budget left."""

    def __init__(self, stage: str, budget_s: float):
        super().__init__(f"{stage} gave up after {budget_s:g} s")
        self.stage, self.budget_s = stage, budget_s


class ComputeBudget:
    """Cooperative deadline for one computation (thread-local, so nested helpers can check it)."""

    _local = threading.local()

    def __init__(self, seconds: Optional[float]):
        self.seconds = seconds
        self.deadline = None if not seconds else time.monotonic() + seconds

    @classmethod
    def current(cls) -> Optional["ComputeBudget"]:
        return getattr(cls._local, "budget", None)

    @classmethod
    def check(cls, stage: str) -> None:
        b = cls.current()
        if b is not None and b.deadline is not None and time.monotonic() > b.deadline:
            raise BudgetExceeded(stage, b.seconds)

    @classmethod
    def remaining(cls) -> Optional[float]:
        b = cls.current()
        if b is None or b.deadline is None:
            return None
        return b.deadline - time.monotonic()

    @classmethod
    @contextmanager
    def limited(cls, seconds: float, stage: str) -> Iterator[None]:
        """Run a sub-step under a tighter deadline. Raises `SubBudgetExceeded` (not a `BudgetExceeded`) if the
        sub-step's own limit expires first, so callers can give up on the step but continue the request; when
        the request's overall deadline is what expired, plain `BudgetExceeded` propagates as usual."""
        outer = cls.current()
        sub = ComputeBudget(seconds)
        if outer is not None and outer.deadline is not None and sub.deadline is not None \
                and outer.deadline <= sub.deadline:
            yield                                   # the overall deadline is the binding one
            return
        cls._local.budget = sub
        try:
            yield
        except BudgetExceeded as e:
            if outer is not None and outer.deadline is not None and time.monotonic() > outer.deadline:
                raise
            raise SubBudgetExceeded(stage, seconds) from e
        finally:
            cls._local.budget = outer

    @contextmanager
    def active(self) -> Iterator["ComputeBudget"]:
        prev = ComputeBudget.current()
        if prev is not None:                        # nested computation keeps the outer (earlier) deadline
            yield prev
            return
        ComputeBudget._local.budget = self
        try:
            yield self
        finally:
            ComputeBudget._local.budget = None
