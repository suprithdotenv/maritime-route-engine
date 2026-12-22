"""QA priority 5 (API contract) and the HTTP-facing part of 8 (security)."""
import json

import pytest
from shapely.geometry import box

from app.api.v1.router import get_engine, rate_limit
from app.core.config import settings
from app.main import app

ROUTE = {"origin": {"lon": -20, "lat": 0}, "destination": {"lon": 20, "lat": 0}}


def _envelope(r, status, code=None):
    assert r.status_code == status, r.text
    body = r.json()
    assert set(body) == {"error"}, body
    err = body["error"]
    assert {"code", "message", "details"} <= set(err) and isinstance(err["details"], dict)
    assert err.get("request_id") and err["request_id"] == r.headers.get("x-request-id", err["request_id"])
    if code:
        assert err["code"] == code
    return err


@pytest.mark.parametrize("method,path,status,code", [
    ("get", "/api/v1/does-not-exist", 404, "NOT_FOUND"),
    ("get", "/api/v1/ports/nope", 404, "NOT_FOUND"),
    ("get", "/api/v1/routes/sets/nope", 404, "NOT_FOUND"),
    ("get", "/api/v1/voyages/nope", 404, "NOT_FOUND"),
    ("get", "/api/v1/constraints/exclusion-zones/nope/events", 404, "NOT_FOUND"),
    ("get", "/api/v1/routes/candidates", 405, "METHOD_NOT_ALLOWED"),
    ("delete", "/api/v1/ports", 405, "METHOD_NOT_ALLOWED"),
    ("get", "/api/v1/ports?limit=0", 422, "VALIDATION_ERROR"),
])
def test_error_envelope_on_all_v1_errors(client, method, path, status, code):
    _envelope(getattr(client, method)(path), status, code)


@pytest.mark.parametrize("body", [b"{not json", b"[]", b'{"origin": {"lon": "abc", "lat": 0}}',
                                  b'{"origin": {"lon": NaN, "lat": 0}, "destination": {"lon": 1, "lat": 1}}',
                                  b'{"origin": {"lon": 1e400, "lat": 0}, "destination": {"lon": 1, "lat": 1}}'])
def test_malformed_bodies_get_422_envelope_without_echoing_input(client, body):
    r = client.post("/api/v1/routes/candidates", content=body, headers={"content-type": "application/json"})
    err = _envelope(r, 422, "VALIDATION_ERROR")
    assert "abc" not in json.dumps(err) and "input" not in json.dumps(err)


def test_reroute_unknown_route_set_and_zone_ids(client):
    r = client.post("/api/v1/routes/reroute", json={"current_position": {"lon": -15, "lat": 0},
                                                    "destination": ROUTE["destination"],
                                                    "previous_route_set_id": "missing"})
    _envelope(r, 404, "NOT_FOUND")
    r = client.post("/api/v1/routes/candidates", json={**ROUTE, "constraints": {"zone_ids": ["ghost"]}})
    assert _envelope(r, 404, "NOT_FOUND")["details"]["zone_ids"] == ["ghost"]


class _Boom:
    spatial = type("S", (), {"is_ready": True})()
    graph = type("G", (), {"is_loaded": True})()

    def generate_candidates(self, *a, **k):
        raise RuntimeError("secret-internal-detail /srv/db password=hunter2")


def test_500_is_enveloped_and_leaks_nothing(client, monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, get_engine, lambda: _Boom())
    r = client.post("/api/v1/routes/candidates", json=ROUTE, headers={"X-Request-ID": "qa-boom"})
    assert r.status_code == 500
    err = r.json()["error"]
    assert err["code"] == "INTERNAL_ERROR" and err["request_id"] == "qa-boom"
    assert "hunter2" not in r.text and "secret-internal" not in r.text and "Traceback" not in r.text


def test_500_response_carries_request_id_header(client, monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, get_engine, lambda: _Boom())
    r = client.post("/api/v1/routes/candidates", json=ROUTE, headers={"X-Request-ID": "qa-boom"})
    assert r.headers.get("x-request-id") == "qa-boom"


@pytest.mark.parametrize("case", ["reroute_short_pair", "voyage_short_pair", "voyage_nan", "evaluate_short_pair",
                                  "evaluate_nan", "delete_referenced_vessel"])
def test_bad_input_is_4xx_not_500(client, case):
    hdr = {"content-type": "application/json"}
    vessel = client.post("/api/v1/vessels", json={"name": "v", "vessel_type": "tanker",
                                                  "service_speed_kn": 12}).json()["id"]
    if case == "reroute_short_pair":
        r = client.post("/api/v1/routes/reroute", json={"current_position": {"lon": -15, "lat": 0},
                                                        "destination": ROUTE["destination"],
                                                        "previous_route": [[1], [2, 2]], "persist": False})
    elif case == "voyage_short_pair":
        r = client.post("/api/v1/voyages", json={"name": "v", "route": {"coordinates": [[1], [2, 2]]}})
    elif case == "voyage_nan":
        r = client.post("/api/v1/voyages", content=b'{"name":"v","route":{"coordinates":[[NaN,0],[1,1]]}}',
                        headers=hdr)
    elif case == "evaluate_short_pair":
        r = client.post("/api/v1/routes/evaluate", json={"vessel_id": vessel, "coordinates": [[1], [2, 2]],
                                                         "departure_time": "2027-01-01T00:00:00Z"})
    elif case == "evaluate_nan":
        r = client.post("/api/v1/routes/evaluate", headers=hdr, content=json.dumps(
            {"vessel_id": vessel, "coordinates": [[float("nan"), 0], [2, 2]],
             "departure_time": "2027-01-01T00:00:00Z"}).encode())
    else:
        client.post("/api/v1/voyages", json={"name": "v", "vessel_id": vessel,
                                             "route": {"coordinates": [[-20, 30], [20, 30]]}})
        r = client.delete(f"/api/v1/vessels/{vessel}")
    assert 400 <= r.status_code < 500, (r.status_code, r.text[:200])


@pytest.mark.parametrize("path", ["legacy_route", "voyage_create"])
def test_endpoints_refuse_while_engine_not_ready(client, monkeypatch, canal_world, path):
    from app.geo.spatial_index import SpatialIndex
    from app.routing.engine import RouteEngine
    from app.routing.global_graph import GlobalRoutingGraph
    from app.routing.route_validation import RouteValidator
    from app.services.routing_service import routing_service

    si = SpatialIndex(loader=None, geometries=[box(-40, -40, 40, 40)])            # not initialised
    graph = GlobalRoutingGraph(cache_path=None, spatial=si, dataset_fingerprint="x", passages={})
    cold = RouteEngine(spatial=si, graph=graph, validator=RouteValidator(spatial=si))
    if path == "legacy_route":
        monkeypatch.setattr(routing_service, "engine", cold)
        r = client.post("/route", json=ROUTE)
    else:
        monkeypatch.setitem(app.dependency_overrides, get_engine, lambda: cold)
        r = client.post("/api/v1/voyages", json={"name": "v", "route": {"coordinates": [[-20, 30], [20, 30]]}})
    assert r.status_code == 503 and not si.is_ready and not graph.is_loaded


def test_health_readiness_and_legacy_health(client, monkeypatch):
    from app.geo.spatial_index import SpatialIndex
    from app.routing.engine import RouteEngine
    from app.routing.global_graph import GlobalRoutingGraph
    r = client.get("/api/v1/health")
    assert r.status_code == 200 and r.json()["status"] == "ready"
    si = SpatialIndex(loader=None, geometries=[box(0, 0, 1, 1)])
    cold = RouteEngine(spatial=si, graph=GlobalRoutingGraph(cache_path=None, spatial=si, dataset_fingerprint="x",
                                                            passages={}))
    monkeypatch.setitem(app.dependency_overrides, get_engine, lambda: cold)
    from app.core.status import engine_status
    # Process-wide state: without a dataset an earlier app startup in this run leaves it "failed".
    monkeypatch.setattr(engine_status, "state", "loading")
    r = client.get("/api/v1/health")
    assert r.status_code == 503 and r.json()["status"] == "not_ready" and not si.is_ready
    _envelope(client.post("/api/v1/routes/candidates", json=ROUTE), 503, "ENGINE_NOT_READY")
    monkeypatch.setattr(engine_status, "state", "failed")
    _envelope(client.post("/api/v1/routes/candidates", json=ROUTE), 503, "ENGINE_UNAVAILABLE")
    legacy = client.get("/health")
    assert legacy.status_code == 200 and legacy.json()["status"] in ("healthy", "degraded")


def test_legacy_routes_keep_fastapi_error_shape(client):
    r = client.post("/route", json={"origin": {"lon": 500, "lat": 0}})
    assert r.status_code == 422 and "detail" in r.json() and "error" not in r.json()
    assert client.get("/api/does-not-exist").json() == {"detail": "Not Found"}


def test_cors_allows_only_configured_origins(client):
    ok = client.get("/api/v1/health", headers={"Origin": settings.cors_origins[0]})
    assert ok.headers.get("access-control-allow-origin") == settings.cors_origins[0]
    assert "access-control-allow-credentials" not in ok.headers
    evil = client.get("/api/v1/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers
    pre = client.options("/api/v1/routes/candidates", headers={"Origin": "https://evil.example",
                                                               "Access-Control-Request-Method": "POST"})
    assert pre.status_code == 400 and "access-control-allow-origin" not in pre.headers
    assert "*" not in settings.cors_origins


def test_request_id_is_bounded_and_generated(client):
    r = client.get("/api/v1/health", headers={"X-Request-ID": "a" * 500})
    assert r.headers["x-request-id"] == "a" * 64
    gen = client.get("/api/v1/health").headers["x-request-id"]
    assert len(gen) == 32 and gen.isalnum()


def test_actor_header_is_bounded_and_marked_unverified(client):
    z = client.post("/api/v1/constraints/exclusion-zones", headers={"X-Actor": "x" * 500},
                    json={"name": "a", "kind": "circle", "center": [30, 30], "radius_km": 10})
    assert z.status_code == 201
    assert z.json()["created_by"] == "unverified:" + "x" * 100
    client.delete(f"/api/v1/constraints/exclusion-zones/{z.json()['id']}")


def test_rate_limit_envelope_and_scope(client, monkeypatch):
    monkeypatch.setattr(settings, "route_rate_limit_per_minute", 2)
    rate_limit._hits.clear()
    try:
        body = {"coordinates": [[-20, 30], [20, 30]], "constraints": {"use_saved_zones": False}}
        assert [client.post("/api/v1/routes/validate", json=body).status_code for _ in range(2)] == [200, 200]
        err = _envelope(client.post("/api/v1/routes/candidates", json=ROUTE), 429, "RATE_LIMITED")
        assert 1 <= err["details"]["retry_after_s"] <= 61
        assert client.get("/api/v1/ports").status_code == 200                     # cheap endpoints unaffected
    finally:
        rate_limit._hits.clear()


def test_input_size_limits_on_lists(client):
    too_many = {"coordinates": [[0, 0]] * (settings.max_validate_points + 1)}
    _envelope(client.post("/api/v1/routes/validate", json=too_many), 422, "VALIDATION_ERROR")
    wps = [{"lon": 0, "lat": 30}] * (settings.max_waypoints + 1)
    _envelope(client.post("/api/v1/routes/candidates", json={**ROUTE, "waypoints": wps}), 422, "VALIDATION_ERROR")
    zone = {"kind": "polygon", "coordinates": [[0, 0], [1, 0], [1, 1]] * 400}
    _envelope(client.post("/api/v1/routes/candidates",
                          json={**ROUTE, "constraints": {"inline_zones": [zone]}}), 422, "VALIDATION_ERROR")


def test_oversized_body_rejected(client):
    big = b'{"coordinates":[[0,0],[1,1]],"pad":"' + b"x" * (20 * 1024 * 1024) + b'"}'
    r = client.post("/api/v1/routes/validate", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 413
