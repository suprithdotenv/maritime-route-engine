"""QA priority 9 (performance on the synthetic engine) plus determinism and concurrency.

Bounds are deliberately loose (regression tripwires, not benchmarks). Run with `-s` to print the numbers that
docs/qa/phase1_review.md records.
"""
import statistics
import threading
import time

import pytest
from shapely.geometry import box

from app.routing.constraints import ConstraintSet, ExclusionZone, build_zone_geometry
from tests.qa._helpers import make_engine

O, D = (-20.0, 0.0), (20.0, 0.0)


def _p50(fn, n=5):
    ts = []
    for _ in range(n):
        t = time.perf_counter()
        fn()
        ts.append((time.perf_counter() - t) * 1000)
    return statistics.median(ts)


def test_synthetic_latency(canal_world, record_property):
    _, graph, engine, _ = canal_world
    zone = ConstraintSet([ExclusionZone(id="z", name="z",
                                        geometry=build_zone_geometry("circle", center=(0, 0), radius_km=150))])
    graph.request_graph(zone)                                            # warm the edge-geometry cache
    nums = {
        "single_route_ms": _p50(lambda: engine.generate_candidates(O, D, max_alternatives=1)),
        "three_candidates_ms": _p50(lambda: engine.generate_candidates(O, D, max_alternatives=3)),
        "three_candidates_zone_ms": _p50(lambda: engine.generate_candidates(O, D, constraints=zone), n=3),
        "graph_copy_ms": _p50(lambda: graph.request_graph(), n=20),
        "graph_copy_constrained_ms": _p50(lambda: graph.request_graph(zone), n=20),
    }
    for k, v in nums.items():
        record_property(k, round(v, 1))
    print("\nQA perf (canal world, %d nodes / %d edges): %s" % (
        graph.graph.number_of_nodes(), graph.graph.number_of_edges(), {k: round(v, 1) for k, v in nums.items()}))
    assert nums["single_route_ms"] < 2000 and nums["three_candidates_ms"] < 6000


def _lattice_graph(step=3.5, lat_range=(-70.0, 75.0)):
    """Same size/attributes as the production 3.5° lattice graph (all-water), without the slow build."""
    import networkx as nx
    import numpy as np
    from app.geo.geometry import geodesic_distance_km
    G = nx.Graph()
    lons, lats = np.arange(-180.0, 180.0, step), np.arange(lat_range[0], lat_range[1], step)
    for i, lon in enumerate(lons):
        for j, lat in enumerate(lats):
            G.add_node((float(lon), float(lat)), node_type="ocean_grid")
            for di, dj in ((1, 0), (0, 1), (1, 1), (1, -1)):
                if 0 <= j + dj < len(lats):
                    n2 = (float(lons[(i + di) % len(lons)]), float(lats[j + dj]))
                    G.add_edge((float(lon), float(lat)), n2, weight=geodesic_distance_km((lon, lat), n2),
                               edge_type="ocean_edge")
    return G


def test_graph_copy_cost_at_production_lattice_size(record_property):
    """request_graph() copies the whole shared graph per request; measure it at production size."""
    from app.geo.spatial_index import SpatialIndex
    from app.routing.global_graph import GlobalRoutingGraph
    graph = GlobalRoutingGraph(cache_path=None, spatial=SpatialIndex.from_geometries([box(-180, -90, 180, 90)]),
                               dataset_fingerprint="x", passages={})
    graph._graph = _lattice_graph()
    copy_ms = _p50(lambda: graph.request_graph(), n=10)
    zone = ConstraintSet([ExclusionZone(id="z", name="z", geometry=box(-10, -10, 10, 10))])
    t = time.perf_counter()
    graph.request_graph(zone)
    first_zone_ms = (time.perf_counter() - t) * 1000
    copy_zone_ms = _p50(lambda: graph.request_graph(zone), n=10)
    record_property("big_graph_copy_ms", round(copy_ms, 1))
    print(f"\nQA perf (lattice {graph.graph.number_of_nodes()} nodes / {graph.graph.number_of_edges()} edges): "
          f"copy p50 {copy_ms:.1f} ms; first constrained copy {first_zone_ms:.0f} ms (edge-geometry cache build); "
          f"constrained copy p50 {copy_zone_ms:.1f} ms")
    assert copy_ms < 500 and copy_zone_ms < 1000


def test_deterministic_geometry(canal_world):
    _, _, engine, _ = canal_world
    zone = ConstraintSet([ExclusionZone(id="z", name="z", geometry=box(-1, -3, 1, 3))])
    runs = [engine.generate_candidates(O, D, waypoints=[(0, 30)], constraints=zone) for _ in range(2)]
    strip = lambda r: [(c["strategy"], c["coordinates"], c["distance_km"]) for c in r["candidates"]]  # noqa: E731
    assert strip(runs[0]) == strip(runs[1]) and runs[0]["rejected"] == runs[1]["rejected"]


def test_concurrent_requests_match_serial_and_leave_graph_intact(canal_world):
    _, graph, engine, _ = canal_world
    n0, e0 = graph.graph.number_of_nodes(), graph.graph.number_of_edges()
    cases = [dict(), dict(constraints=ConstraintSet([ExclusionZone(id="a", name="a", geometry=box(-1, -3, 1, 3))])),
             dict(waypoints=[(0, -30)]), dict(constraints=ConstraintSet([ExclusionZone(
                 id="b", name="b", geometry=box(-12, 2, 12, 39))]))]
    serial = [[c["coordinates"] for c in engine.generate_candidates(O, D, max_alternatives=1, **kw)["candidates"]]
              for kw in cases]
    out, errs = [None] * 4, []

    def run(i):
        try:
            out[i] = [c["coordinates"] for c in
                      engine.generate_candidates(O, D, max_alternatives=1, **cases[i])["candidates"]]
        except Exception as ex:  # pragma: no cover - reported below
            errs.append(ex)
    threads = [threading.Thread(target=run, args=(i,)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert not errs
    assert out == serial
    assert (graph.graph.number_of_nodes(), graph.graph.number_of_edges()) == (n0, e0)
    assert not any(d.get("node_type") == "query_port" for _, d in graph.graph.nodes(data=True))
