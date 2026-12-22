"""Repair curated passage-corridor edges that cut across land in the water dataset.

Hand-curated canal/strait waypoints are approximate; in narrow passages (e.g. the ~200-300 m Suez Canal) a
straight edge between two waypoints can clip a bank. Instead of trusting such an edge, we search a fine local
water raster between its endpoints and replace it by the found water path, simplified by exact line-of-sight
(every simplified segment passes `segment_in_water_exact`). If no water path exists at any resolution, the edge
is reported as unrepaired and left out of the graph.
"""
from __future__ import annotations

import math
from typing import List, Optional, Sequence, Tuple

import networkx as nx
import numpy as np

from app.core.concurrency import ComputeBudget

LonLat = Tuple[float, float]
NEIGHBOURS = ((0, 1), (1, 0), (1, 1), (1, -1), (0, -1), (-1, 0), (-1, -1), (-1, 1))


def _raster_path(spatial, a: LonLat, b: LonLat, step: float, pad: float, ok=None,
                 max_cells: int = 1_500_000) -> Optional[List[LonLat]]:
    xs = np.arange(min(a[0], b[0]) - pad, max(a[0], b[0]) + pad + step, step)
    ys = np.arange(min(a[1], b[1]) - pad, max(a[1], b[1]) + pad + step, step)
    if len(xs) * len(ys) > max_cells:
        return None
    X, Y = np.meshgrid(xs, ys)
    wet = spatial.points_in_water(X.ravel(), Y.ravel()).reshape(X.shape)
    if ok is not None and ok.point_blocked is not None:
        wet &= ~ok.point_blocked(X.ravel(), Y.ravel()).reshape(X.shape)
    H, W = wet.shape
    G = nx.Graph()
    ii, jj = np.nonzero(wet)
    for i, j in zip(ii.tolist(), jj.tolist()):
        for di, dj in NEIGHBOURS[:4]:
            i2, j2 = i + di, j + dj
            if 0 <= i2 < H and 0 <= j2 < W and wet[i2, j2]:
                G.add_edge((i, j), (i2, j2), weight=math.hypot(di, dj))

    def cell(p: LonLat) -> Optional[Tuple[int, int]]:
        j0 = int(round((p[0] - xs[0]) / step))
        i0 = int(round((p[1] - ys[0]) / step))
        best, best_d = None, float("inf")
        for r in range(0, 6):
            for i in range(i0 - r, i0 + r + 1):
                for j in range(j0 - r, j0 + r + 1):
                    if (i, j) in G:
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

    for _ in range(200):
        ComputeBudget.check("water path search")
        try:
            path = nx.astar_path(G, ca, cb, heuristic=lambda u, v: math.hypot(u[0] - v[0], u[1] - v[1]),
                                 weight="weight")
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            return None
        # Raster steps between wet cell centres can still clip a bank: drop failing steps and search again.
        bad = [(u, v) for u, v in zip(path, path[1:]) if not _seg_ok(spatial, ok, ll(u), ll(v))]
        if not bad:
            return [a] + [ll(c) for c in path] + [b]
        G.remove_edges_from(bad)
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
