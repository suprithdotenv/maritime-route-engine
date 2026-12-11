"""QA priority 2 (exclusion-zone enforcement) and 3 (no-route handling)."""
from datetime import datetime, timedelta, timezone

import pytest
from shapely.geometry import Point, box

from app.routing.constraints import (
    ConstraintError, ConstraintSet, ExclusionZone, build_zone_geometry,
)
from tests.qa._helpers import (
    assert_continuity, assert_route_safe, assert_structured_failure, make_engine,
)

O, D = (-20.0, 0.0), (20.0, 0.0)
T = datetime(2027, 3, 1, 12, 0, tzinfo=timezone.utc)


def Z(zid, geom, **kw):
    return ExclusionZone(id=zid, name=zid, geometry=geom, **kw)


def _ok_and_avoids(engine, water, zones, o=O, d=D, **kw):
    res = engine.generate_candidates(o, d, constraints=ConstraintSet(zones, at_time=T), max_alternatives=3, **kw)
    assert res["status"] == "ok", res.get("reason_code")
    assert_continuity(res)
    for c in res["candidates"]:
        assert_route_safe(c["coordinates"], water, [z.geometry for z in zones])
    return res


# ------------------------------------------------------------------------------------- enforcement
@pytest.mark.parametrize("geom", [
    build_zone_geometry("polygon", coordinates=[(-1, -3), (1, -3), (1, 3), (-1, 3)]),
    build_zone_geometry("circle", center=(0, 0), radius_km=120),
    # raw polygon lies on land north of the canal; only its 200 km buffer covers the canal
    build_zone_geometry("polygon", coordinates=[(-2, 1.05), (2, 1.05), (2, 3), (-2, 3)], buffer_distance_km=200),
], ids=["polygon", "circle", "buffer-only"])
def test_zone_kinds_block_the_canal(canal_world, geom):
    _, _, engine, water = canal_world
    res = _ok_and_avoids(engine, water, [Z("z", geom)])
    assert all(not c["traversed_passages"] for c in res["candidates"])


def test_zone_touching_route_line_is_never_entered(canal_world):
    """Zone whose southern edge lies exactly on the straight path (y = 30)."""
    _, _, engine, water = canal_world
    zone = Z("touch", box(-5, 30, 5, 35))
    _ok_and_avoids(engine, water, [zone], o=(-20, 30), d=(20, 30))


def test_zone_over_whole_corridor_and_detours_is_structured_failure(canal_world):
    _, _, engine, _ = canal_world
    wall = Z("wall", box(10, -45, 11, 45))
    res = engine.generate_candidates(O, D, constraints=ConstraintSet([wall], at_time=T), max_alternatives=3)
    assert_structured_failure(res)


@pytest.mark.parametrize("where,role", [((20, 0), "destination"), ((0, 32), "waypoint 1"), ((-20, 0), "origin")])
def test_zone_containing_route_point_is_constraint_conflict(canal_world, where, role):
    _, _, engine, _ = canal_world
    zone = Z("cover", build_zone_geometry("circle", center=where, radius_km=50))
    res = engine.generate_candidates(O, D, waypoints=[(0, 32)], constraints=ConstraintSet([zone], at_time=T))
    assert_structured_failure(res)
    assert res["reason_code"] == "CONSTRAINT_CONFLICT" and res["failure_details"]["role"] == role


def test_reroute_respects_new_zone_and_flags_previous(canal_world):
    _, _, engine, water = canal_world
    prev = engine.generate_candidates(O, D, max_alternatives=1)["candidates"][0]["coordinates"]
    zone = Z("closure", build_zone_geometry("circle", center=(0, 0), radius_km=150, buffer_distance_km=20))
    res = engine.reroute((-15.0, 0.0), D, constraints=ConstraintSet([zone], at_time=T), previous_route=prev,
                         speed_kn=12)
    assert res["status"] == "ok"
    assert_continuity(res)
    for c in res["candidates"]:
        assert_route_safe(c["coordinates"], water, [zone.geometry])
    assert res["comparison"]["previous_route_still_valid"] is False
    assert res["comparison"]["affected_zone_ids"] == ["closure"]


# ------------------------------------------------------------------------------------- validity window
def test_validity_window_boundaries_and_timezones():
    g = box(0, 0, 1, 1)
    plus5 = timezone(timedelta(hours=5))
    zones = [Z("from_now", g, valid_from=T),                                     # inclusive start
             Z("ends_now", g, valid_to=T),                                       # exclusive end
             Z("naive_from", g, valid_from=T.replace(tzinfo=None)),              # naive treated as UTC
             Z("offset_from", g, valid_from=T.astimezone(plus5)),                # same instant, +05:00
             Z("offset_future", g, valid_from=T.replace(tzinfo=plus5)),          # 5 h *earlier* instant → live
             Z("inactive", g, active=False),
             Z("ended_1us_ago", g, valid_to=T - timedelta(microseconds=1))]
    for at in (T, T.replace(tzinfo=None), T.astimezone(plus5)):
        cs = ConstraintSet(zones, at_time=at)
        assert sorted(z.id for z in cs.zones) == ["from_now", "naive_from", "offset_from", "offset_future"], at
        reasons = {z["id"]: z["ignored_reason"] for z in cs.summary()["ignored_zones"]}
        assert reasons == {"ends_now": "outside validity window", "inactive": "inactive",
                           "ended_1us_ago": "outside validity window"}


def test_ignored_zones_do_not_constrain(canal_world):
    _, _, engine, _ = canal_world
    block = build_zone_geometry("circle", center=(0, 0), radius_km=150)
    zs = [Z("future", block, valid_from=T + timedelta(seconds=1)), Z("off", block, active=False)]
    res = engine.generate_candidates(O, D, constraints=ConstraintSet(zs, at_time=T), max_alternatives=1)
    assert res["candidates"][0]["traversed_passages"][0]["id"] == "qa_canal"


def test_api_zone_window_with_naive_evaluate_at(client):
    z = client.post("/api/v1/constraints/exclusion-zones",
                    json={"name": "window", "kind": "circle", "center": [0, 0], "radius_km": 150,
                          "valid_from": "2030-01-01T05:00:00+05:00", "valid_to": "2030-01-02T00:00:00Z"})
    assert z.status_code == 201, z.text
    zid = z.json()["id"]
    try:
        def applied(at):
            r = client.post("/api/v1/routes/validate",
                            json={"coordinates": [[-20, 0], [20, 0]],
                                  "constraints": {"zone_ids": [zid], "evaluate_at": at}}).json()
            return [a["id"] for a in r["constraints"]["applied_zones"]], r["is_valid"]
        assert applied("2029-12-31T23:59:59") == ([], True)                      # naive = UTC, 1 s before
        assert applied("2030-01-01T00:00:00") == ([zid], False)                  # inclusive start (00:00Z)
        assert applied("2030-01-01T23:59:59+00:00") == ([zid], False)
        assert applied("2030-01-02T00:00:00Z") == ([], True)                     # exclusive end
    finally:
        client.delete(f"/api/v1/constraints/exclusion-zones/{zid}")


# ------------------------------------------------------------------------------------- geometry edge cases
@pytest.mark.parametrize("kind,kw,inside,far", [
    ("polygon", dict(coordinates=[(179.0, 0), (179.9, 0), (179.9, 1), (179.0, 1)], buffer_distance_km=50),
     (179.5, 0.5), (0.0, 0.5)),
    ("circle", dict(center=(179.0, 0), radius_km=50, buffer_distance_km=100), (179.0, 0.0), (0.0, 0.0)),
    ("polygon", dict(coordinates=[(0, 88.5), (10, 88.5), (10, 88.9), (0, 88.9)], buffer_distance_km=200),
     (5.0, 89.5), (-170.0, 87.0)),                                               # (5, 89.5) is 67 km away
], ids=["polygon-antimeridian", "circle-antimeridian", "polygon-pole"])
def test_buffered_zone_near_antimeridian_or_pole(kind, kw, inside, far):
    try:
        g = build_zone_geometry(kind, **kw)
    except ConstraintError as e:
        assert e.code == "UNSUPPORTED_GEOMETRY"                                  # rejecting is acceptable
        return
    cs = ConstraintSet([Z("z", g)])
    assert g.is_valid
    assert cs.point_violations(*inside) == ["z"], "drawn area is not blocked"
    assert cs.point_violations(*far) == [], "far-away area is blocked"


def test_zone_geometry_input_rejections():
    bad = [("polygon", dict(coordinates=[(0, 0), (1, 1), (1, 0), (0, 1)])),         # bow-tie
           ("polygon", dict(coordinates=[(0, 0), (1, 0), (2, 0)])),                 # zero area
           ("polygon", dict(coordinates=[(170, 0), (-170, 0), (-170, 1)])),          # spans > 180°
           ("circle", dict(center=(179.8, 0), radius_km=50)),                         # crosses antimeridian
           ("circle", dict(center=(0, 88.9), radius_km=50)),                          # reaches pole
           ("polygon", dict(coordinates=[(0, 0), (1, 0), (float("nan"), 1)])),
           ("circle", dict(center=(0, 0), radius_km=float("nan")))]
    for kind, kw in bad:
        with pytest.raises(ConstraintError):
            build_zone_geometry(kind, **kw)


def test_point_on_zone_boundary_counts_as_inside():
    cs = ConstraintSet([Z("b", box(0, 0, 1, 1))])
    assert cs.point_violations(1.0, 0.5) == ["b"]
    assert cs.segment_violations((1, -1), (1, 2)) == ["b"]                       # meridian along the east edge


# ------------------------------------------------------------------------------------- no-route
def test_no_route_cases_are_structured():
    lakes = [box(-20, -5, -10, 5), box(10, -5, 20, 5)]                          # disconnected water bodies
    si, graph, engine = make_engine(lakes, lat_range=(-4.5, 4.6), step=2.0)
    assert_structured_failure(engine.generate_candidates((-15, 0), (15, 0)))
    res = engine.generate_candidates((0, 0), (15, 0))                           # origin far inland
    assert_structured_failure(res)
    assert res["reason_code"] == "PORT_NOT_SNAPPABLE"
    res = engine.reroute((-15, 0), (15, 0), previous_route=[(-15, 0), (15, 0)])
    assert_structured_failure(res)
    assert res["comparison"]["previous_route_still_valid"] is False


def test_legacy_route_no_route_is_structured(client, monkeypatch, canal_world):
    from app.services.routing_service import routing_service
    monkeypatch.setattr(routing_service, "engine", canal_world[2])
    r = client.post("/route/debug", json={"origin": {"lon": 0, "lat": 12}, "destination": {"lon": 20, "lat": 0}})
    assert r.status_code == 200
    b = r.json()
    assert b["route_found"] is False and b["coordinates"] == [] and b["error_detail"]
    assert b["debug"]["reason_code"] == "PORT_NOT_SNAPPABLE"
    ok = client.post("/route", json={"origin": {"lon": -20, "lat": 0}, "destination": {"lon": 20, "lat": 0}}).json()
    assert ok["route_found"] is True and ok["traversed_chokepoints"] == ["qa_canal"]
