"""Lazy raster water-path search (app/routing/corridor_repair.py).

The previous implementation rasterised the whole box, built a NetworkX graph and ran A*. The array A* must
find paths of the same optimal cost on the same grid; the lazy raster must test far fewer cells, keep every
segment exactly in water, honour exclusion policies and stop when the compute budget runs out."""
import math

import networkx as nx
import numpy as np
import pytest
import shapely
from shapely.geometry import LineString, Polygon, box

from app.core.concurrency import BudgetExceeded, ComputeBudget
from app.geo.spatial_index import SpatialIndex
from app.routing import corridor_repair as cr

# Water square with three land "fingers" that force a winding (fjord-like) path from west to east.
WATER = box(0, 0, 10, 10)
FINGERS = [box(2, 0, 2.6, 8), box(4.5, 2, 5.1, 10), box(7, 0, 7.6, 8)]
SEA = WATER.difference(FINGERS[0]).difference(FINGERS[1]).difference(FINGERS[2])
A, B = (1.0, 1.0), (9.0, 1.0)
PAD = 9.5   # the raster box is the a-b bounding box plus pad: room to go around the fingers


class CountingIndex:
    """SpatialIndex wrapper that counts how many raster points were water-tested."""

    def __init__(self, si):
        self.si = si
        self.points_tested = 0

    def points_in_water(self, lons, lats):
        self.points_tested += len(lons)
        return self.si.points_in_water(lons, lats)

    def segment_in_water_exact(self, a, b):
        return self.si.segment_in_water_exact(a, b)


@pytest.fixture(scope="module")
def si():
    return SpatialIndex.from_geometries([SEA])


def _grid(si, step):
    xs = np.arange(A[0] - PAD, B[0] + PAD + step, step)
    ys = np.arange(A[1] - PAD, B[1] + PAD + step, step)
    X, Y = np.meshgrid(xs, ys)
    wet = si.points_in_water(X.ravel(), Y.ravel()).reshape(X.shape)
    cell = lambda p: (int(round((p[1] - ys[0]) / step)), int(round((p[0] - xs[0]) / step)))  # noqa: E731
    return wet, cell(A), cell(B)


@pytest.mark.parametrize("step", [0.1, 0.05])
def test_astar_matches_networkx_optimum(si, step):
    """Same grid, same 8-connectivity and step costs as the previous NetworkX implementation."""
    wet, ca, cb = _grid(si, step)
    H, W = wet.shape
    G = nx.Graph()
    for i, j in zip(*np.nonzero(wet)):
        for di, dj in cr.NEIGHBOURS[:4]:
            i2, j2 = i + di, j + dj
            if 0 <= i2 < H and 0 <= j2 < W and wet[i2, j2]:
                G.add_edge((int(i), int(j)), (int(i2), int(j2)), weight=math.hypot(di, dj))
    expected = nx.astar_path_length(G, ca, cb, heuristic=lambda u, v: math.hypot(u[0] - v[0], u[1] - v[1]))

    def is_wet(i, j):
        return 0 <= i < H and 0 <= j < W and bool(wet[i, j])

    path = cr._astar(ca, cb, is_wet, set())
    assert path[0] == ca and path[-1] == cb
    assert all(max(abs(u[0] - v[0]), abs(u[1] - v[1])) == 1 and is_wet(*v) for u, v in zip(path, path[1:]))
    cost = sum(math.hypot(u[0] - v[0], u[1] - v[1]) for u, v in zip(path, path[1:]))
    assert cost == pytest.approx(expected, rel=1e-12)
    # A removed step is never used.
    banned = {(path[3], path[4]), (path[4], path[3])}
    detour = cr._astar(ca, cb, is_wet, banned)
    assert all((u, v) not in banned for u, v in zip(detour, detour[1:]))


@pytest.mark.parametrize("step", [0.1, 0.05])
def test_raster_path_is_exactly_in_water(si, step):
    path = cr._raster_path(si, A, B, step, PAD)
    assert path is not None and path[0] == A and path[-1] == B
    for u, v in zip(path, path[1:]):
        assert si.segment_in_water_exact(u, v)


def test_lazy_search_tests_fewer_cells_than_the_box():
    # Open water between nearby points inside a large box: the eager version tested every cell.
    big = SpatialIndex.from_geometries([box(-20, -20, 20, 20)])
    counting = CountingIndex(big)
    step, pad = 0.01, 0.5
    path = cr._raster_path(counting, (0.0, 0.0), (3.0, 3.0), step, pad, max_cells=10_000_000)
    assert path is not None
    box_cells = len(np.arange(-pad, 3.0 + pad + step, step)) ** 2
    assert counting.points_tested < box_cells / 2


def test_repair_edge_routes_around_fingers_and_respects_policy(si):
    path = cr.repair_edge(si, A, B, resolutions=((0.1, PAD),))
    assert path is not None
    for u, v in zip(path, path[1:]):
        assert si.segment_in_water_exact(u, v)
    # Block the only gap past the middle finger: no path may exist any more.
    gap = Polygon([(4.4, 0), (5.2, 0), (5.2, 2.05), (4.4, 2.05)])
    blocked = cr.SegmentPolicy(
        segment_ok=lambda a, b: not gap.intersects(LineString([a, b])),
        point_blocked=lambda xs, ys: shapely.contains_xy(gap, xs, ys))
    assert cr.repair_edge(si, A, B, resolutions=((0.1, PAD),), ok=blocked) is None


def test_search_stops_when_budget_is_exhausted(si):
    with pytest.raises(BudgetExceeded):
        with ComputeBudget(1e-9).active():
            cr._raster_path(si, A, B, 0.05, PAD)   # (0.01 exceeds max_cells and returns early)
