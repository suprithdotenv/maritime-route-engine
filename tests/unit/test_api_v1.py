"""Contract tests for /api/v1 on the synthetic world (no dataset needed)."""
import pytest
from fastapi.testclient import TestClient

import app.db.base as dbbase
from app.api.v1.router import get_engine, rate_limit
from app.db.base import Database
from app.main import app
from tests.unit.test_routing_synthetic import ORIGIN, DEST, world  # noqa: F401  (fixture)


@pytest.fixture(scope="module")
def client(world, tmp_path_factory):
    _, _, engine = world
    db = Database(f"sqlite:///{tmp_path_factory.mktemp('db') / 'api.db'}")
    dbbase._db = db
    app.dependency_overrides[get_engine] = lambda: engine
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
    dbbase._db = None


def _req(**kw):
    body = {"origin": {"lon": ORIGIN[0], "lat": ORIGIN[1]}, "destination": {"lon": DEST[0], "lat": DEST[1]}}
    body.update(kw)
    return body


def test_health_ready_and_request_id(client):
    r = client.get("/api/v1/health", headers={"X-Request-ID": "abc123"})
    assert r.status_code == 200 and r.json()["status"] == "ready"
    assert r.headers["X-Request-ID"] == "abc123"


def test_ports_catalogue(client):
    r = client.get("/api/v1/ports", params={"q": "singapore"})
    assert r.status_code == 200
    assert r.json()["ports"][0]["id"] == "singapore-keppel" and "provenance" in r.json()
    assert client.get("/api/v1/ports/nope").json()["error"]["code"] == "NOT_FOUND"


def test_port_catalogue_is_the_world_port_index(client):
    r = client.get("/api/v1/ports", params={"limit": 1}).json()
    assert r["total"] > 3500 and "World Port Index" in r["provenance"]


def test_old_seed_ids_still_resolve(client):
    for old in ("singapore", "rotterdam", "mumbai-jnpt", "panama-balboa-pacific"):
        r = client.get(f"/api/v1/ports/{old}")
        assert r.status_code == 200, old
        assert old in r.json()["aliases"]


def test_mumbai_port_and_jnpa_are_separate_ports(client):
    mumbai = client.get("/api/v1/ports", params={"q": "Mumbai Port"}).json()["ports"][0]
    jnpa = client.get("/api/v1/ports", params={"q": "JNPA"}).json()["ports"][0]
    assert mumbai["name"] == "Mumbai Port" and jnpa["name"].startswith("Jawaharlal Nehru Port")
    assert mumbai["id"] != jnpa["id"]
    # Positions checked on satellite imagery: Mumbai's enclosed docks, JNPA's container terminals (~11 km apart).
    assert abs(mumbai["lat"] - 18.948) < 0.005 and abs(mumbai["lon"] - 72.845) < 0.005
    assert abs(jnpa["lat"] - 18.95) < 0.005 and abs(jnpa["lon"] - 72.95) < 0.005
    assert mumbai.get("image") is None  # the Wikidata image is the Port Trust emblem, not the port


def test_indian_major_ports_are_searchable_by_official_names(client):
    for q in ("Chennai Port", "Visakhapatnam Port", "Cochin Port", "Paradip Port", "Deendayal Port",
              "New Mangalore Port", "V.O. Chidambaranar", "Tuticorin", "Kandla", "Nhava Sheva"):
        ports = client.get("/api/v1/ports", params={"q": q, "limit": 3}).json()["ports"]
        assert ports and ports[0]["country"] == "India", q


def test_port_filters_and_index(client):
    naval = client.get("/api/v1/ports", params={"category": "naval", "limit": 500}).json()
    assert naval["total"] > 0 and all(p["category"] == "naval" for p in naval["ports"])
    india = client.get("/api/v1/ports", params={"country": "IN", "limit": 500}).json()
    assert india["total"] > 40 and all(p["country"] == "India" for p in india["ports"])
    assert client.get("/api/v1/ports", params={"category": "nope"}).json()["total"] == 0
    idx = client.get("/api/v1/ports/index").json()
    assert idx["fields"][:5] == ["id", "name", "country", "lon", "lat"]
    assert len(idx["rows"]) == client.get("/api/v1/ports", params={"limit": 1}).json()["total"]


def test_candidates_persisted_and_retrievable(client):
    r = client.post("/api/v1/routes/candidates", json=_req())
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ok" and body["candidates"] and body["route_set_id"]
    assert all(c["validation"]["is_valid"] for c in body["candidates"])
    again = client.get(f"/api/v1/routes/sets/{body['route_set_id']}").json()
    assert [c["id"] for c in again["candidates"]] == [c["id"] for c in body["candidates"]]


def test_zone_crud_audit_and_enforcement(client):
    z = client.post("/api/v1/constraints/exclusion-zones", headers={"X-Actor": "tester"},
                    json={"name": "Canal closure", "kind": "circle", "center": [0, 0], "radius_km": 150,
                          "reason": "test"})
    assert z.status_code == 201, z.text
    zid = z.json()["id"]
    assert z.json()["effective_now"] is True

    r = client.post("/api/v1/routes/candidates", json=_req()).json()
    assert r["status"] == "ok"
    assert zid in [a["id"] for a in r["constraints"]["applied_zones"]]
    assert all(not c["traversed_passages"] for c in r["candidates"])

    # deactivate → canal usable again
    assert client.patch(f"/api/v1/constraints/exclusion-zones/{zid}", json={"active": False}).status_code == 200
    r2 = client.post("/api/v1/routes/candidates", json=_req(max_alternatives=1)).json()
    assert r2["candidates"][0]["traversed_passages"][0]["id"] == "test_canal"

    assert client.delete(f"/api/v1/constraints/exclusion-zones/{zid}").status_code == 204
    assert client.get(f"/api/v1/constraints/exclusion-zones/{zid}").status_code == 404
    events = client.get(f"/api/v1/constraints/exclusion-zones/{zid}/events").json()
    assert [e["event_type"] for e in events] == ["created", "updated", "deleted"]
    assert events[0]["actor"] == "unverified:tester"


def test_invalid_zone_rejected_with_code(client):
    r = client.post("/api/v1/constraints/exclusion-zones",
                    json={"name": "bowtie", "kind": "polygon", "coordinates": [[0, 0], [1, 1], [1, 0], [0, 1]]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_GEOMETRY"


def test_validation_error_envelope(client):
    r = client.post("/api/v1/routes/candidates", json={"origin": {"lon": 500, "lat": 0}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"


def test_inline_zone_no_feasible_route(client):
    wall = {"kind": "polygon", "coordinates": [[10, -45], [13, -45], [13, 45], [10, 45]]}
    r = client.post("/api/v1/routes/candidates",
                    json=_req(constraints={"use_saved_zones": False, "inline_zones": [wall]})).json()
    assert r["status"] == "no_feasible_route" and r["candidates"] == []


def test_validate_endpoint(client):
    r = client.post("/api/v1/routes/validate",
                    json={"coordinates": [[-20, 10], [20, 10]], "constraints": {"use_saved_zones": False}}).json()
    assert r["is_valid"] is False and r["invalid_segments"][0]["reason_code"] == "LAND_INTERSECTION"


def test_reroute_by_route_set_reference(client):
    base = client.post("/api/v1/routes/candidates", json=_req(max_alternatives=1)).json()
    body = {"current_position": {"lon": -15, "lat": 0}, "destination": {"lon": DEST[0], "lat": DEST[1]},
            "previous_route_set_id": base["route_set_id"], "speed_kn": 12,
            "constraints": {"use_saved_zones": False,
                            "inline_zones": [{"kind": "circle", "center": [0, 0], "radius_km": 150}]}}
    r = client.post("/api/v1/routes/reroute", json=body).json()
    assert r["status"] == "ok"
    assert r["comparison"]["previous_route_still_valid"] is False
    assert r["comparison"]["affected_zone_ids"] == ["inline-1"]


def test_rate_limit(client, monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "route_rate_limit_per_minute", 1)
    rate_limit._hits.clear()
    client.post("/api/v1/routes/validate", json={"coordinates": [[-20, 30], [20, 30]]})
    r = client.post("/api/v1/routes/validate", json={"coordinates": [[-20, 30], [20, 30]]})
    assert r.status_code == 429 and r.json()["error"]["code"] == "RATE_LIMITED"
    rate_limit._hits.clear()


def test_vessel_and_evaluate(client):
    bad = client.post("/api/v1/vessels", json={"name": "x", "vessel_type": "tanker", "service_speed_kn": 12,
                                               "imo_number": "1234568"})
    assert bad.status_code == 422
    v = client.post("/api/v1/vessels", json={"name": "Test Tanker", "vessel_type": "tanker", "imo_number": "9074729",
                                             "service_speed_kn": 13, "ref_speed_kn": 13, "ref_consumption_tpd": 40,
                                             "fuel_type": "vlsfo"})
    assert v.status_code == 201, v.text
    base = client.post("/api/v1/routes/candidates", json=_req(max_alternatives=1)).json()
    r = client.post("/api/v1/routes/evaluate", json={"route_set_id": base["route_set_id"], "vessel_id": v.json()["id"],
                                                     "departure_time": "2026-12-12T00:00:00Z"})
    assert r.status_code == 200, r.text
    e = r.json()["evaluations"][0]
    expected_h = e["distance_km"] / (13 * 1.852)
    assert abs(e["duration"]["value"] - expected_h) < 0.05
    assert abs(e["fuel"]["value"] - 40 * expected_h / 24) < 0.1
    assert abs(e["co2"]["value"] - e["fuel"]["value"] * 3.151) < 0.1
    # no reference point -> abstain, never a default curve
    v2 = client.post("/api/v1/vessels", json={"name": "NoCurve", "vessel_type": "bulk_carrier",
                                              "service_speed_kn": 12}).json()
    e2 = client.post("/api/v1/routes/evaluate", json={"route_set_id": base["route_set_id"], "vessel_id": v2["id"],
                                                      "departure_time": "2026-12-12T00:00:00Z"}).json()["evaluations"][0]
    assert e2["fuel"]["abstained"] and e2["fuel"]["value"] is None


def test_voyage_approval_workflow_and_revalidation(client):
    base = client.post("/api/v1/routes/candidates", json=_req(max_alternatives=1)).json()
    v = client.post("/api/v1/voyages", json={"name": "V1", "route": {"route_set_id": base["route_set_id"]}},
                    headers={"X-Actor": "planner"})
    assert v.status_code == 201, v.text
    vid = v.json()["id"]
    assert v.json()["route_versions"][0]["validation"]["is_valid"]
    assert client.post(f"/api/v1/voyages/{vid}/approve", json={}).json()["error"]["code"] == "INVALID_STATE"
    assert client.post(f"/api/v1/voyages/{vid}/submit", json={}).json()["status"] == "pending_review"
    r = client.post(f"/api/v1/voyages/{vid}/approve", json={"acknowledge_limitations": False})
    assert r.json()["error"]["code"] == "ACKNOWLEDGEMENT_REQUIRED"

    # a closure appears after submission → approval is refused
    z = client.post("/api/v1/constraints/exclusion-zones",
                    json={"name": "late closure", "kind": "circle", "center": [0, 0], "radius_km": 150}).json()
    r = client.post(f"/api/v1/voyages/{vid}/approve", json={"acknowledge_limitations": True},
                    headers={"X-Actor": "master"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "ROUTE_NO_LONGER_VALID"

    # reroute → new version → resubmit → approve
    rr = client.post("/api/v1/routes/candidates", json=_req(max_alternatives=1)).json()
    nv = client.post(f"/api/v1/voyages/{vid}/route-versions",
                     json={"route_set_id": rr["route_set_id"], "reason": "avoid closure"}).json()
    assert nv["current_version"] == 2 and nv["status"] == "draft"
    client.post(f"/api/v1/voyages/{vid}/submit", json={}, headers={"X-Actor": "planner"})
    ok = client.post(f"/api/v1/voyages/{vid}/approve", json={"acknowledge_limitations": True, "comment": "ok"},
                     headers={"X-Actor": "master"}).json()
    assert ok["status"] == "approved"
    appr = [e for e in ok["events"] if e["event_type"] == "approved"][0]
    assert appr["details"]["identity_verified"] is False and appr["version"] == 2
    assert [rv["version"] for rv in ok["route_versions"]] == [1, 2]
    client.delete(f"/api/v1/constraints/exclusion-zones/{z['id']}")


def test_meta(client):
    m = client.get("/api/v1/meta").json()
    assert m["limits"]["max_waypoints"] == 10
    assert any(p["id"] == "panama_canal" and not p["supported"] for p in m["passages"])
