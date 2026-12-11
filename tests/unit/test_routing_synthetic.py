"""Fast Phase-1 routing guarantees on synthetic water geometry (no dataset required).

World: open water box(-40..40, -40..40) with two land blocks (x -5..5) separated by a 1°-wide
channel along the equator. The channel is registered as passage "test_canal". Water is split along
x=0 into two polygons to emulate the split-tile product (segments crossing the seam are covered by
the union only).
"""
from datetime import datetime, timedelta, timezone

import pytest
from shapely.geometry import box, LineString

from app.geo.spatial_index import SpatialIndex
from app.geo.geometry import geodesic_distance_km, route_total_distance_km, split_antimeridian
from app.routing.constraints import (
    ConstraintSet, ConstraintError, ExclusionZone, build_zone_geometry, geodesic_circle,
)
from app.routing.engine import RouteEngine
from app.routing.global_graph import GlobalRoutingGraph
from app.routing.regional_refinement import RegionalRouteRefiner
from app.routing.route_validation import RouteValidator

LAND_N = box(-5, 0.5, 5, 25)
LAND_S = box(-5, -25, 5, -0.5)
WATER = box(-40, -40, 40, 40).difference(LAND_N).difference(LAND_S)
PIECES = [WATER.intersection(box(-40, -40, 0, 40)), WATER.intersection(box(0, -40, 40, 40))]
CANAL = {"test_canal": {"name": "Test Canal", "corridor": [(-7, 0), (-4, 0), (0, 0), (4, 0), (7, 0)],
                        "bbox": (-7, -1, 7, 1), "supported": True}}
ORIGIN, DEST = (-20.0, 0.0), (20.0, 0.0)


def _zone(zid, geom, **kw):
    return ExclusionZone(id=zid, name=zid, geometry=geom, **kw)


@pytest.fixture(scope="module")
def world():
    si = SpatialIndex.from_geometries(PIECES)
    graph = GlobalRoutingGraph(cache_path=None, grid_step_deg=3.0, spatial=si, lat_range=(-38.5, 39.0),
                               dataset_fingerprint="synthetic", passages=CANAL)
    graph.load_or_build()
    engine = RouteEngine(spatial=si, graph=graph, refiner=RegionalRouteRefiner(),
                         validator=RouteValidator(spatial=si))
    return si, graph, engine


def _assert_clean(si, coords, zones=()):
    coords = [tuple(c) for c in coords]
    for a, b in zip(coords, coords[1:]):
        assert si.segment_in_water_exact(a, b), f"segment {a}->{b} crosses land"
        for z in zones:
            assert not LineString([a, b]).intersects(z.geometry), f"segment {a}->{b} enters {z.id}"


# ------------------------------------------------------------------ spatial
def test_seam_union_and_land_detection(world):
    si, _, _ = world
    assert si.segment_in_water_exact((-20, 30), (20, 30))          # crosses the x=0 seam, all water
    assert not si.segment_in_water_exact((-20, 10), (20, 10))      # crosses LAND_N


def test_exact_check_catches_land_thinner_than_sampling():
    strip = box(4.99, -1, 5.01, 4)                                  # ~2 km wide land strip
    si = SpatialIndex.from_geometries([box(0, 0, 10, 10).difference(strip)])
    assert not si.segment_in_water_exact((1, 1), (9, 1.3))
    report = RouteValidator(spatial=si).validate_route([(1, 1), (9, 1.3)])
    assert not report["is_valid"] and report["invalid_segments"][0]["reason_code"] == "LAND_INTERSECTION"


def test_snap_reports_distance_and_fails_far_inland(world):
    si, _, _ = world
    ok = si.snap(-4.9, 10.0)                                        # just inside LAND_N's west edge
    assert ok.ok and ok.distance_km > 0 and si.is_point_in_water(*ok.point)
    assert not si.snap(0.0, 12.0).ok                                # ~5° from any water


def test_antimeridian_split():
    parts = split_antimeridian([(170, 0), (-170, 10)])
    assert parts[0][-1][0] == 180.0 and parts[1][0][0] == -180.0


# -------------------------------------------------------------- constraints
def test_zone_geometry_rules():
    c = geodesic_circle(0, 0, 100)
    # radius ~100 km → east-west half-width ≈ 0.898°
    assert abs(c.bounds[2] - 0.898) < 0.01
    with pytest.raises(ConstraintError):
        build_zone_geometry("polygon", coordinates=[(0, 0), (1, 1), (1, 0), (0, 1)])  # bow-tie
    with pytest.raises(ConstraintError):
        build_zone_geometry("circle", center=(0, 0), radius_km=-5)
    plain = build_zone_geometry("polygon", coordinates=[(0, 0), (1, 0), (1, 1), (0, 1)])
    buffered = build_zone_geometry("polygon", coordinates=[(0, 0), (1, 0), (1, 1), (0, 1)], buffer_distance_km=20)
    assert buffered.contains(plain) and buffered.area > plain.area


def test_validity_window_and_inactive_zones():
    now = datetime.now(timezone.utc)
    g = box(0, 0, 1, 1)
    zs = [_zone("future", g, valid_from=now + timedelta(days=1)),
          _zone("expired", g, valid_to=now - timedelta(days=1)),
          _zone("inactive", g, active=False),
          _zone("live", g, valid_from=now - timedelta(days=1), valid_to=now + timedelta(days=1))]
    cs = ConstraintSet(zs, at_time=now)
    assert [z.id for z in cs.zones] == ["live"]
    assert {z["id"] for z in cs.summary()["ignored_zones"]} == {"future", "expired", "inactive"}
    assert cs.segment_violations((-1, 0.5), (2, 0.5)) == ["live"]


# ------------------------------------------------------------------ engine
def test_shortest_uses_canal_and_alternative_avoids_it(world):
    si, _, engine = world
    res = engine.generate_candidates(ORIGIN, DEST, max_alternatives=3)
    assert res["status"] == "ok"
    cands = res["candidates"]
    assert cands[0]["traversed_passages"][0]["id"] == "test_canal"
    assert cands[0]["distance_km"] < 1.05 * geodesic_distance_km(ORIGIN, DEST)
    avoid = [c for c in cands if c["strategy"] == "avoid:test_canal"]
    assert avoid and not avoid[0]["traversed_passages"]
    for c in cands:
        assert c["validation"]["is_valid"]
        _assert_clean(si, c["coordinates"])
    if len(cands) < 3:
        assert res["fewer_alternatives_reason"]


def test_exclusion_zone_is_hard_constraint(world):
    si, _, engine = world
    zone = _zone("canal_block", geodesic_circle(0, 0, 150))
    res = engine.generate_candidates(ORIGIN, DEST, constraints=ConstraintSet([zone]), max_alternatives=3)
    assert res["status"] == "ok"
    for c in res["candidates"]:
        assert not c["traversed_passages"]
        _assert_clean(si, c["coordinates"], [zone])
    assert res["candidates"][0]["distance_km"] > 1.3 * geodesic_distance_km(ORIGIN, DEST)


def test_endpoint_inside_zone_is_constraint_conflict(world):
    _, _, engine = world
    res = engine.generate_candidates(ORIGIN, DEST, constraints=ConstraintSet([_zone("z", box(18, -2, 22, 2))]))
    assert res["status"] == "no_feasible_route" and res["reason_code"] == "CONSTRAINT_CONFLICT"
    assert res["candidates"] == []


def test_fully_blocked_returns_no_feasible_route(world):
    _, _, engine = world
    wall = _zone("wall", box(10, -45, 13, 45))
    res = engine.generate_candidates(ORIGIN, DEST, constraints=ConstraintSet([wall]))
    assert res["status"] == "no_feasible_route"
    assert res["reason_code"] in {"NO_FEASIBLE_ROUTE", "PORT_NOT_CONNECTABLE"}
    assert res["candidates"] == []


def test_mandatory_waypoint_order(world):
    si, _, engine = world
    wp = (0.0, 32.0)
    res = engine.generate_candidates(ORIGIN, DEST, waypoints=[wp], max_alternatives=1)
    assert res["status"] == "ok"
    c = res["candidates"][0]
    assert len(c["legs"]) == 2
    coords = [tuple(p) for p in c["coordinates"]]
    assert wp in coords
    i = coords.index(wp)
    assert all(p[0] <= 0.0 + 1e-6 for p in coords[: i + 1][-3:])   # approaches from the west
    _assert_clean(si, coords)


def test_reroute_flags_previous_route_and_compares(world):
    si, _, engine = world
    base = engine.generate_candidates(ORIGIN, DEST, max_alternatives=1)["candidates"][0]
    zone = _zone("new_closure", geodesic_circle(0, 0, 150))
    res = engine.reroute((-15.0, 0.0), DEST, constraints=ConstraintSet([zone]),
                         previous_route=base["coordinates"], speed_kn=12)
    cmp_ = res["comparison"]
    assert res["status"] == "ok"
    assert cmp_["previous_route_still_valid"] is False
    assert cmp_["affected_zone_ids"] == ["new_closure"]
    assert cmp_["candidates"][0]["expected_delay_hours"] > 0
    for c in res["candidates"]:
        _assert_clean(si, c["coordinates"], [zone])


def test_shared_graph_is_not_mutated(world):
    _, graph, engine = world
    n, e = graph.graph.number_of_nodes(), graph.graph.number_of_edges()
    engine.generate_candidates(ORIGIN, DEST, constraints=ConstraintSet([_zone("z", geodesic_circle(0, 0, 150))]))
    assert (graph.graph.number_of_nodes(), graph.graph.number_of_edges()) == (n, e)
    assert not any(d.get("node_type") == "query_port" for _, d in graph.graph.nodes(data=True))


def test_antimeridian_route_is_short():
    si = SpatialIndex.from_geometries([box(165, -10, 180, 10), box(-180, -10, -165, 10)])
    g = GlobalRoutingGraph(cache_path=None, grid_step_deg=2.0, spatial=si, lat_range=(-9, 9),
                           dataset_fingerprint="am", passages={})
    g.load_or_build()
    assert g.manifest["build_stats"]["antimeridian_edges"] > 0
    eng = RouteEngine(spatial=si, graph=g, refiner=RegionalRouteRefiner(), validator=RouteValidator(spatial=si))
    res = eng.generate_candidates((170.0, 0.5), (-170.0, 0.5), max_alternatives=1)
    assert res["status"] == "ok", res.get("message")
    c = res["candidates"][0]
    assert c["distance_km"] < 1.1 * geodesic_distance_km((170.0, 0.5), (-170.0, 0.5))
    assert c["validation"]["is_valid"]


def test_reroute_compares_remaining_route_only(world):
    _, _, engine = world
    base = engine.generate_candidates(ORIGIN, DEST, max_alternatives=1)["candidates"][0]
    res = engine.reroute((10.0, 0.0), DEST, previous_route=base["coordinates"])
    cmp_ = res["comparison"]
    assert cmp_["previous_route_still_valid"] is True
    assert abs(cmp_["previous_distance_km"] - geodesic_distance_km((10.0, 0.0), DEST)) < 30
    assert cmp_["current_position_off_route_km"] < 60
    assert abs(cmp_["candidates"][0]["added_distance_km"]) < 30
