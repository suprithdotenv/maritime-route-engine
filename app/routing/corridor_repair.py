"""Repair curated passage-corridor edges that cut across land in the water dataset.

Hand-curated canal/strait waypoints are approximate; in narrow passages (e.g. the ~200-300 m Suez Canal) a
straight edge between two waypoints can clip a bank. Instead of trusting such an edge, we search a fine local
water raster between its endpoints and replace it by the found water path, simplified by exact line-of-sight
(every simplified segment passes `segment_in_water_exact`). If no water path exists at any resolution, the edge
is reported as unrepaired and left out of the graph.
"""
from __future__ import annotations

import heapq
import math
from typing import List, Optional, Sequence, Tuple

import numpy as np

from app.core.concurrency import ComputeBudget

LonLat = Tuple[float, float]
NEIGHBOURS = ((0, 1), (1, 0), (1, 1), (1, -1), (0, -1), (-1, 0), (-1, -1), (-1, 1))


TILE = 64                 # raster cells per tile side; water is evaluated one tile at a time, on demand
_SQRT2 = math.sqrt(2.0)


def _raster_path(spatial, a: LonLat, b: LonLat, step: float, pad: float, ok=None,
                 max_cells: int = 1_500_000) -> Optional[List[LonLat]]:
    """Shortest 8-connected path a→b over a water raster of `step` degrees around the bounding box (+`pad`).

    The raster is lazy: a tile's cells are tested against the water polygons (one vectorised query per tile)
    only when the A* search first reaches it, and the search runs directly on the array. A search that
    follows open water touches a corridor of tiles instead of the whole box, which is what made cold
    harbour connections in fjords and archipelagos take minutes (and overrun the compute budget, because
    rasterising and building a NetworkX graph of the full box could not be interrupted).
    Raster steps that still clip a bank under the exact test are dropped and the search is repeated."""
    xs = np.arange(min(a[0], b[0]) - pad, max(a[0], b[0]) + pad + step, step)
    ys = np.arange(min(a[1], b[1]) - pad, max(a[1], b[1]) + pad + step, step)
    H, W = len(ys), len(xs)
    if H * W > max_cells:
        return None
    wet = np.zeros((H, W), dtype=bool)
    done = np.zeros(((H + TILE - 1) // TILE, (W + TILE - 1) // TILE), dtype=bool)

    def tile(ti: int, tj: int) -> None:
        ComputeBudget.check("water path search")
        i0, j0 = ti * TILE, tj * TILE
        i1, j1 = min(i0 + TILE, H), min(j0 + TILE, W)
        X, Y = np.meshgrid(xs[j0:j1], ys[i0:i1])
        block = spatial.points_in_water(X.ravel(), Y.ravel())
        if ok is not None and ok.point_blocked is not None:
            block &= ~np.asarray(ok.point_blocked(X.ravel(), Y.ravel()), dtype=bool)
        wet[i0:i1, j0:j1] = block.reshape(X.shape)
        done[ti, tj] = True

    def is_wet(i: int, j: int) -> bool:
        if not (0 <= i < H and 0 <= j < W):
            return False
        if not done[i // TILE, j // TILE]:
            tile(i // TILE, j // TILE)
        return bool(wet[i, j])

    def connected(i: int, j: int) -> bool:   # a wet cell with at least one wet neighbour
        return is_wet(i, j) and any(is_wet(i + di, j + dj) for di, dj in NEIGHBOURS)

    def cell(p: LonLat) -> Optional[Tuple[int, int]]:
        j0 = int(round((p[0] - xs[0]) / step))
        i0 = int(round((p[1] - ys[0]) / step))
        best, best_d = None, float("inf")
        for r in range(0, 6):
            for i in range(i0 - r, i0 + r + 1):
                for j in range(j0 - r, j0 + r + 1):
                    if connected(i, j):
                        d = (i - i0) ** 2 + (j - j0) ** 2
                        if d < best_d and _seg_ok(spatial, ok, p, (float(xs[j]), float(ys[i]))):
                            best, best_d = (i, j), d
            if best is not None:
                return best
        return None

    ca, cb = cell(a), cell(b)
    if ca is None or cb is None:
        return None

    def ll(c):
        return (float(xs[c[1]]), float(ys[c[0]]))

    removed: set = set()
    for _ in range(200):
        path = _astar(ca, cb, is_wet, removed)
        if path is None:
            return None
        # Raster steps between wet cell centres can still clip a bank: drop failing steps and search again.
        bad = [(u, v) for u, v in zip(path, path[1:]) if not _seg_ok(spatial, ok, ll(u), ll(v))]
        if not bad:
            return [a] + [ll(c) for c in path] + [b]
        for u, v in bad:
            removed.add((u, v))
            removed.add((v, u))
    return None


def _astar(start, goal, is_wet, removed) -> Optional[List[Tuple[int, int]]]:
    """A* on the 8-connected raster with Euclidean step costs (admissible, consistent heuristic)."""
    gi, gj = goal

    def h(c):
        return math.hypot(c[0] - gi, c[1] - gj)

    g = {start: 0.0}
    parent = {start: None}
    heap = [(h(start), 0.0, start)]
    closed = set()
    pops = 0
    while heap:
        _, gc, c = heapq.heappop(heap)
        if c in closed:
            continue
        if c == goal:
            out = []
            while c is not None:
                out.append(c)
                c = parent[c]
            return out[::-1]
        closed.add(c)
        pops += 1
        if pops % 4096 == 0:
            ComputeBudget.check("water path search")
        ci, cj = c
        for di, dj in NEIGHBOURS:
            n = (ci + di, cj + dj)
            if n in closed or not is_wet(n[0], n[1]) or (c, n) in removed:
                continue
            ng = gc + (_SQRT2 if di and dj else 1.0)
            if ng < g.get(n, float("inf")):
                g[n] = ng
                parent[n] = c
                heapq.heappush(heap, (ng + h(n), ng, n))
    return None


def _seg_ok(spatial, ok, a, b) -> bool:
    if not spatial.segment_in_water_exact(a, b):
        return False
    return ok is None or ok.segment_ok is None or ok.segment_ok(a, b)


class SegmentPolicy:
    """Optional extra hard constraints (exclusion zones) for raster search and simplification."""

    def __init__(self, segment_ok=None, point_blocked=None):
        self.segment_ok = segment_ok
        self.point_blocked = point_blocked


def _simplify(spatial, pts: Sequence[LonLat], ok=None) -> Optional[List[LonLat]]:
    """Greedy exact line-of-sight simplification; every output segment passes the exact water test."""
    out = [pts[0]]
    i = 0
    n = len(pts)
    while i < n - 1:
        # binary-ish search for the farthest visible point, then linear back-off
        lo, hi, best = i + 1, n - 1, None
        while lo <= hi:
            mid = (lo + hi) // 2
            if _seg_ok(spatial, ok, pts[i], pts[mid]):
                best, lo = mid, mid + 1
            else:
                hi = mid - 1
        if best is None:
            return None  # even adjacent raster cells are not exactly connected
        out.append(pts[best])
        i = best
    return out


def repair_edge(spatial, a: LonLat, b: LonLat,
                resolutions: Sequence[Tuple[float, float]] = ((0.004, 0.08), (0.001, 0.03), (0.0005, 0.015)),
                ok: Optional[SegmentPolicy] = None, max_cells: int = 1_500_000) -> Optional[List[LonLat]]:
    """Water path a→b (inclusive) whose every segment passes the exact water test (and `ok`), or None."""
    for step, pad in resolutions:
        ComputeBudget.check("water path search")
        raw = _raster_path(spatial, a, b, step, pad, ok=ok, max_cells=max_cells)
        if raw is None:
            continue
        simp = _simplify(spatial, raw, ok=ok)
        if simp is not None:
            return [(round(p[0], 5), round(p[1], 5)) for p in simp]
    return None
