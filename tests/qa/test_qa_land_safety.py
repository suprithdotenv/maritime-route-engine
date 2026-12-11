"""QA priority 1 (land-crossing prevention) and 4 (continuity) on synthetic geometry.

Every status=ok result is checked with the independent oracle in _helpers (0.5 km geodesic sampling against
raw shapely geometry); every failure must be structured.
"""
import math
import random

import pytest
from shapely.geometry import LineString, box
from shapely.ops import unary_union

from app.geo.spatial_index import SpatialIndex
from app.routing.constraints import ConstraintSet, ExclusionZone
from app.routing.route_validation import RouteValidator
from tests.qa._helpers import (
    assert_continuity, assert_route_safe, assert_structured_failure, make_engine,
)

# "Gauntlet": open sea with ~2 km-wide strips, small islands and a bay closed off by a thin spit, i.e. land that
# the sampled checks (15 km graph edges, 10 km corridor edges, 5 km smoothing) can step over.
GAUNTLET_LAND = [
    box(-10.01, -8, -9.99, 8),            # 2 km wide, 16° long strip
    box(4.99, -3, 5.01, 12),               # 2 km strip
    box(-2, -2, -1.9, -1.9),               # 11 km islet
    box(12, 2, 12.03, 2.03),               # 3 km islet
    box(15, 5, 20, 5.02),                  # thin E-W spit …
    box(15, 5, 15.02, 9), box(19.98, 5, 20, 9),
    box(15, 8.98, 18.5, 9),                # … forming a bay open only to the north-east (18.5..20, y=9)
]
GAUNTLET_WATER = box(-30, -30, 30, 30).difference(unary_union(GAUNTLET_LAND))


@pytest.fixture(scope="module")
def gauntlet():
    si, graph, engine = make_engine([GAUNTLET_WATER], lat_range=(-28.5, 29.0))
    return si, engine


GAUNTLET_ODS = [((-20, 0), (20, 0)), ((-12, 3), (-8, 3)), ((-20, -5), (17.5, 7.0)),   # last: port inside the bay
                ((0, -10), (0, 10)), ((-3, -3), (13, 3)), ((17.5, 7.0), (25, 20))]


@pytest.mark.parametrize("od", GAUNTLET_ODS, ids=[f"{o}->{d}" for o, d in GAUNTLET_ODS])
def test_gauntlet_never_returns_land_crossing(gauntlet, od):
    si, engine = gauntlet
    res = engine.generate_candidates(od[0], od[1], max_alternatives=3, refinement_level=2)
    if res["status"] == "ok":
        assert_continuity(res)
        for c in res["candidates"]:
            assert_route_safe(c["coordinates"], GAUNTLET_WATER)
    else:
        assert_structured_failure(res)


def test_seam_union_does_not_hide_land(canal_world):
    """Pieces overlap at the x=0 seam; a segment crossing the seam AND land must still fail."""
    si, _, _, _ = canal_world
    v = RouteValidator(spatial=si)
    assert v.validate_route([(-20, 30), (20, 30)])["is_valid"]                   # seam, all water
    assert not v.validate_route([(-1, 10), (1, 10)])["is_valid"]                 # seam inside LAND_N
    assert not v.validate_route([(-3, 0), (3, 0.8)])["is_valid"]                 # clips the canal bank


def test_pinch_point_between_touching_water_polygons_is_not_water():
    si = SpatialIndex.from_geometries([box(0, 0, 1, 1), box(1, 1, 2, 2)])       # touch at a single vertex
    assert not RouteValidator(spatial=si).validate_route([(0.5, 0.5), (1.5, 1.5)])["is_valid"]


@pytest.mark.parametrize("bad", [[(1, 1), (float("nan"), 1)], [(1, 1), (float("inf"), 2)], [(1, 1), (181, 1)],
                                 [(1, 1)], []])
def test_validator_rejects_degenerate_input(bad):
    si = SpatialIndex.from_geometries([box(-10, -10, 10, 10)])
    rep = RouteValidator(spatial=si).validate_route(bad)
    assert rep["is_valid"] is False


class _ShortcutRefiner:
    """Simulates a refinement/smoothing bug: returns the straight start→end line, ignoring land."""

    def refine_route(self, coarse, **kw):
        return {"refined_route": [coarse[0], coarse[-1]], "node_count": 2, "edge_count": 1}


class _NaNRefiner:
    def refine_route(self, coarse, **kw):
        return {"refined_route": [coarse[0], (float("nan"), float("nan")), coarse[-1]], "node_count": 3,
                "edge_count": 2}


@pytest.mark.parametrize("refiner", [_ShortcutRefiner(), _NaNRefiner()], ids=["shortcut", "nan"])
def test_bad_refinement_falls_back_to_validated_coarse(canal_world, refiner):
    from tests.qa.conftest import CANAL, CANAL_PIECES
    si, graph, engine = make_engine(CANAL_PIECES, passages=CANAL, refiner=refiner)
    res = engine.generate_candidates((-20, 10), (20, 10), max_alternatives=1)   # straight line crosses LAND_N
    assert res["status"] == "ok"
    c = res["candidates"][0]
    assert any(leg["geometry_source"] == "coarse_fallback" for leg in c["legs"]) and c["warnings"]
    assert_continuity(res)
    assert_route_safe(c["coordinates"], canal_world[3])


def test_bad_refinement_and_invalid_coarse_is_structured_failure():
    """Coarse path over a thin strip (sampling misses it) + a shortcutting refiner → must fail, not return."""
    water = box(-30, -30, 30, 30).difference(box(0.0, -6, 0.02, 6))
    si, graph, engine = make_engine([water], lat_range=(-28.5, 29.0), refiner=_ShortcutRefiner())
    res = engine.generate_candidates((-20, 0.3), (20, 0.3), max_alternatives=3)
    if res["status"] == "ok":
        for c in res["candidates"]:
            assert_route_safe(c["coordinates"], water)
    else:
        assert_structured_failure(res)


@pytest.mark.parametrize("od", [((-1, 0), (1, 0)), ((-20, 0.3), (20, 0.3))])
def test_thin_strip_in_open_sea_is_routable(od):
    strip = box(0.0, -1, 0.02, 1) if od[0][0] == -1 else box(0.0, -6, 0.02, 6)
    water = box(-30, -30, 30, 30).difference(strip)
    si, graph, engine = make_engine([water], lat_range=(-28.5, 29.0))
    res = engine.generate_candidates(od[0], od[1], max_alternatives=3)
    assert res["status"] == "ok", res.get("reason_code")
    for c in res["candidates"]:
        assert_route_safe(c["coordinates"], water)


@pytest.mark.parametrize("kind", ["land", "zone"])
def test_returned_geometry_safe_under_planar_interpretation(kind):
    obstacle = box(-0.5, 59.95, 0.5, 60.01) if kind == "land" else box(-0.5, 59.99, 0.5, 60.01)
    water = box(-30, 30, 30, 75)
    if kind == "land":
        water = water.difference(obstacle)
    si, graph, engine = make_engine([water], lat_range=(31.0, 74.0))
    cs = ConstraintSet([ExclusionZone(id="z", name="z", geometry=obstacle)]) if kind == "zone" else None
    res = engine.generate_candidates((-3.0, 60.0), (3.0, 60.0), constraints=cs, max_alternatives=1)
    assert res["status"] == "ok"
    coords = res["candidates"][0]["coordinates"]
    assert_route_safe(coords, water, [obstacle] if cs else [])                  # geodesic reading: safe
    assert not any(LineString([a, b]).intersects(obstacle) for a, b in zip(coords, coords[1:]))


# ------------------------------------------------------------------------------------------- continuity
def test_waypoints_visited_in_order_even_when_detour(canal_world):
    si, _, engine, water = canal_world
    wps = [(10, 30), (-10, -30), (25, -10)]
    res = engine.generate_candidates((-20, 0), (20, 0), waypoints=wps, max_alternatives=2)
    assert res["status"] == "ok"
    assert_continuity(res)
    for c in res["candidates"]:
        assert_route_safe(c["coordinates"], water)


def test_duplicate_and_coincident_waypoints(canal_world):
    _, _, engine, water = canal_world
    res = engine.generate_candidates((-20, 0), (20, 0), waypoints=[(-20, 0), (0, 30), (0, 30)], max_alternatives=1)
    assert res["status"] == "ok"
    assert_continuity(res)
    assert_route_safe(res["candidates"][0]["coordinates"], water)


def test_antimeridian_route_continuity_and_safety():
    water = [box(150, -40, 180, 40), box(-180, -40, -150, 40)]
    si, graph, engine = make_engine(water)
    for o, d in [((170, 0), (-170, 5)), ((155, -30), (-155, 30))]:
        res = engine.generate_candidates(o, d, max_alternatives=3)
        assert res["status"] == "ok"
        assert_continuity(res)
        straight = engine.validate([o, d])["total_distance_km"]
        for c in res["candidates"]:
            assert c["distance_km"] < 1.25 * straight
            assert_route_safe(c["coordinates"], unary_union(water))


def test_validator_handles_exact_dateline_vertices():
    si = SpatialIndex.from_geometries([box(170, -10, 180, 10), box(-180, -10, -170, 10)])
    v = RouteValidator(spatial=si)
    for route in ([(179.5, 0), (-179.5, 0)], [(180, 0), (-179, 1)], [(-180, 0), (179, 1)], [(175, 0), (180, 0)]):
        assert v.validate_route(route)["is_valid"], route
    assert not v.validate_route([(179.5, 0), (-179.5, 20)])["is_valid"]          # leaves the water box


def test_random_od_pairs_with_random_zones_never_violate(canal_world):
    """Seeded fuzz: random O/D and 0-2 random circle/box zones; ok ⇒ oracle-safe, else structured failure."""
    from app.routing.constraints import build_zone_geometry
    si, _, engine, water = canal_world
    rng = random.Random(1234)
    pts = [(-30, -30), (-25, 5), (-20, 0), (-15, 30), (-8, 0.2), (0, 35), (8, -0.3), (12, -20), (20, 0), (30, 25)]
    for _ in range(10):
        o, d = rng.sample(pts, 2)
        zones = []
        for j in range(rng.randint(0, 2)):
            if rng.random() < 0.5:
                g = build_zone_geometry("circle", center=(rng.uniform(-25, 25), rng.uniform(-25, 25)),
                                        radius_km=rng.uniform(50, 600), buffer_distance_km=rng.choice([0, 30]))
            else:
                x, y = rng.uniform(-25, 20), rng.uniform(-25, 20)
                g = build_zone_geometry("polygon", coordinates=[(x, y), (x + 5, y), (x + 5, y + 3), (x, y + 3)])
            zones.append(ExclusionZone(id=f"z{j}", name="z", geometry=g))
        res = engine.generate_candidates(o, d, constraints=ConstraintSet(zones), max_alternatives=3)
        if res["status"] == "ok":
            assert_continuity(res)
            for c in res["candidates"]:
                assert_route_safe(c["coordinates"], water, [z.geometry for z in zones])
        else:
            assert_structured_failure(res)
            if not zones:
                pytest.fail(f"no zones, connected world, but {res['reason_code']} for {o}->{d}")


def test_no_nan_in_any_numeric_output(canal_world):
    _, _, engine, _ = canal_world
    res = engine.generate_candidates((-20, 0), (20, 0), max_alternatives=3)

    def walk(x):
        if isinstance(x, float):
            assert math.isfinite(x)
        elif isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, (list, tuple)):
            for v in x:
                walk(v)
    walk(res)
