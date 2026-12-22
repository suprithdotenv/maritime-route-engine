"""Production-hardening tests: compute gate, budget, rate limiting, write access, body limits, headers,
artifact integrity and data-failure handling. Synthetic data only."""
import json
import os
import pickle
import subprocess
import sys
import textwrap
import threading
import time
from pathlib import Path

import networkx as nx
import pytest
from fastapi.testclient import TestClient

import app.db.base as dbbase
from app.api.v1.router import get_engine, rate_limit
from app.core.concurrency import (BudgetExceeded, ComputeBudget, ComputeGate, EngineBusy, SubBudgetExceeded,
                                  compute_meter)
from app.core.config import Settings, settings
from app.core.ratelimit import ClientComputeQuota, RateLimitExceeded, SlidingWindowLimiter
from app.core.security import api_limiter, client_ip, compute_quota, write_limiter
from app.db.base import Database
from app.geo import artifacts
from app.geo.artifacts import ArtifactError
from app.main import app
from app.routing.engine import RouteEngine
from tests.unit.test_routing_synthetic import DEST, ORIGIN, world  # noqa: F401  (fixture)

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def client(world, tmp_path_factory):
    _, _, engine = world
    dbbase._db = Database(f"sqlite:///{tmp_path_factory.mktemp('db') / 'hardening.db'}")
    app.dependency_overrides[get_engine] = lambda: engine
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
    dbbase._db = None


def _route_body():
    return {"origin": {"lon": ORIGIN[0], "lat": ORIGIN[1]}, "destination": {"lon": DEST[0], "lat": DEST[1]},
            "max_alternatives": 1, "persist": False}


# ------------------------------------------------------------------ compute gate
def test_gate_is_reentrant_and_serialises():
    gate = ComputeGate(max_waiting=4, wait_timeout_s=5)
    inside, overlap = [0], []

    def work():
        with gate.slot():
            with gate.slot():               # re-entrant (reroute -> generate_candidates)
                inside[0] += 1
                overlap.append(inside[0])
                time.sleep(0.02)
                inside[0] -= 1

    ts = [threading.Thread(target=work) for _ in range(4)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert max(overlap) == 1 and gate.stats["admitted"] == 4


def test_gate_rejects_when_queue_full_and_on_timeout():
    gate = ComputeGate(max_waiting=0, wait_timeout_s=0.1)
    held = threading.Event()
    release = threading.Event()

    def holder():
        with gate.slot():
            held.set()
            release.wait(5)

    t = threading.Thread(target=holder)
    t.start()
    held.wait(5)
    with pytest.raises(EngineBusy):
        with gate.slot():
            pass
    assert gate.stats["rejected_queue_full"] == 1
    gate.max_waiting = 1
    with pytest.raises(EngineBusy):          # waits 0.1 s, then gives up
        with gate.slot():
            pass
    assert gate.stats["rejected_timeout"] == 1 and gate.waiting == 0
    release.set()
    t.join()
    with gate.slot():                        # usable again afterwards
        pass


def test_budget_check_and_nesting():
    with ComputeBudget(0.05).active() as b:
        with ComputeBudget(100).active() as inner:   # nested keeps the outer deadline
            assert inner is b
        time.sleep(0.06)
        with pytest.raises(BudgetExceeded):
            ComputeBudget.check("test")
    ComputeBudget.check("outside")            # no active budget: no-op


def test_engine_budget_exceeded_raises(world):
    si, graph, _ = world
    eng = RouteEngine(spatial=si, graph=graph, budget_s=1e-6, gate=ComputeGate())
    with pytest.raises(BudgetExceeded):
        eng.generate_candidates(ORIGIN, DEST, max_alternatives=1)


def test_validation_stops_within_budget(world):
    """PRI-002: a 20,000-point validation used to run to completion past the budget (65 s for 60 s)."""
    si, graph, _ = world
    eng = RouteEngine(spatial=si, graph=graph, budget_s=0.3, gate=ComputeGate())
    # Long open-water zig-zag in the synthetic world: every segment needs an exact water check.
    coords = [(-30.0 + (i % 200) * 0.3, 30.0 + (i % 2) * 0.5) for i in range(20000)]
    t = time.monotonic()
    with pytest.raises(BudgetExceeded):
        eng.validate(coords)
    assert time.monotonic() - t < 0.3 + 0.5          # stops promptly, not after the whole route


def test_budget_is_checked_inside_exact_water_test(world):
    si, _, _ = world
    with ComputeBudget(1e-9).active():
        time.sleep(0.001)
        with pytest.raises(BudgetExceeded):
            si.segment_in_water_exact((-20.0, 30.0), (20.0, 30.0))


def test_concurrent_requests_do_not_crash_process():
    """Regression for PRA-001: concurrent predicates on shared prepared GEOS geometries segfaulted the process.
    Runs in a subprocess so a crash fails the test instead of killing pytest."""
    code = textwrap.dedent("""
        import random, threading
        from shapely.geometry import Point
        from app.core.concurrency import ComputeGate
        from app.geo.spatial_index import SpatialIndex
        from app.routing.engine import RouteEngine
        random.seed(1)
        # High-vertex polygons: without the gate this workload segfaults in most runs (verified ungated).
        for _ in range(40):
            si = SpatialIndex.from_geometries([Point(i * 3, 0).buffer(1.2, quad_segs=256) for i in range(40)])
            eng = RouteEngine(spatial=si, graph=object(), gate=ComputeGate(max_waiting=64, wait_timeout_s=300))
            segs = [[(random.uniform(-1, 118), random.uniform(-1, 1)), (random.uniform(-1, 118), random.uniform(-1, 1))]
                    for _ in range(60)]
            def work():
                for s in segs:
                    eng.validate(s)
            ts = [threading.Thread(target=work) for _ in range(12)]
            [t.start() for t in ts]; [t.join() for t in ts]
        print("OK")
    """)
    env = {**os.environ, "VOYAGEIQ_PRELOAD": "off"}
    r = subprocess.run([sys.executable, "-c", code], cwd=REPO, env=env, capture_output=True, text=True, timeout=600)
    assert r.returncode == 0 and "OK" in r.stdout, (r.returncode, r.stderr[-2000:])


# ------------------------------------------------------------------ rate limiting
def test_limiter_window_and_key_pruning():
    lim = SlidingWindowLimiter("t", lambda: 2, max_keys=3)
    assert lim.hit("a", now=0)[0] and lim.hit("a", now=1)[0]
    ok, retry = lim.hit("a", now=2)
    assert not ok and 1 <= retry <= 61
    assert lim.hit("a", now=61.5)[0]          # first hit left the window
    for k in ("b", "c"):
        lim.hit(k, now=62)
    assert not lim.hit("d", now=62)[0]        # table full of active clients: fail closed
    assert lim.hit("d", now=200)[0]           # stale keys are swept
    assert lim.tracked_clients == 1


def test_route_rate_limit_returns_retry_after(client, monkeypatch):
    monkeypatch.setattr(settings, "route_rate_limit_per_minute", 1)
    rate_limit._hits.clear()
    try:
        assert client.post("/api/v1/routes/candidates", json=_route_body()).status_code == 200
        r = client.post("/api/v1/routes/candidates", json=_route_body())
        assert r.status_code == 429 and r.json()["error"]["code"] == "RATE_LIMITED"
        assert int(r.headers["Retry-After"]) >= 1
        legacy = client.post("/route", json={"origin": {"lon": ORIGIN[0], "lat": ORIGIN[1]},
                                             "destination": {"lon": DEST[0], "lat": DEST[1]}})
        assert legacy.status_code == 429      # the legacy endpoint is no longer a bypass
    finally:
        rate_limit._hits.clear()


def test_general_api_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "api_rate_limit_per_minute", 2)
    api_limiter.clear()
    try:
        codes = [client.get("/api/v1/ports").status_code for _ in range(3)]
        assert codes == [200, 200, 429]
        assert client.get("/api/v1/health").status_code == 200   # health is exempt
        assert client.get("/api/v1/live").status_code == 200
    finally:
        api_limiter.clear()


def test_engine_busy_maps_to_503(client, world, monkeypatch):
    _, _, engine = world
    monkeypatch.setattr(engine.gate, "max_waiting", 0)
    holding, release = threading.Event(), threading.Event()

    def holder():
        with engine.gate.slot():
            holding.set()
            release.wait(10)

    t = threading.Thread(target=holder)
    t.start()
    holding.wait(5)
    try:
        rate_limit._hits.clear()
        r = client.post("/api/v1/routes/candidates", json=_route_body())
        assert r.status_code == 503 and r.json()["error"]["code"] == "ENGINE_BUSY"
        assert "Retry-After" in r.headers
        h = client.get("/api/v1/health").json()
        assert h["checks"]["route_computing"] is True
    finally:
        release.set()
        t.join()


def test_budget_exceeded_maps_to_503(client, world, monkeypatch):
    _, _, engine = world
    monkeypatch.setattr(engine, "budget_s", 1e-6)
    rate_limit._hits.clear()
    r = client.post("/api/v1/routes/candidates", json=_route_body())
    assert r.status_code == 503 and r.json()["error"]["code"] == "ROUTE_TIMEOUT"


# ------------------------------------------------------------------ write access
ZONE = {"name": "z", "kind": "circle", "center": [0, 0], "radius_km": 50}


def test_write_access_token_mode(client, monkeypatch):
    monkeypatch.setattr(settings, "write_access", "token")
    monkeypatch.setattr(settings, "admin_token", "x" * 32)
    write_limiter.clear()
    r = client.post("/api/v1/constraints/exclusion-zones", json=ZONE)
    assert r.status_code == 401 and r.json()["error"]["code"] == "WRITE_ACCESS_REQUIRED"
    r = client.post("/api/v1/constraints/exclusion-zones", json=ZONE, headers={"Authorization": "Bearer wrong"})
    assert r.status_code == 403
    assert client.post("/api/v1/vessels", json={"name": "v", "vessel_type": "tanker", "service_speed_kn": 12}
                       ).status_code == 401
    r = client.post("/api/v1/constraints/exclusion-zones", json=ZONE, headers={"Authorization": "Bearer " + "x" * 32})
    assert r.status_code == 201
    zid = r.json()["id"]
    assert client.delete(f"/api/v1/constraints/exclusion-zones/{zid}").status_code == 401
    assert client.get("/api/v1/constraints/exclusion-zones").status_code == 200   # reads stay public
    # Anonymous users can still preview their own zone and use it inline
    p = client.post("/api/v1/constraints/exclusion-zones/preview", json=ZONE)
    assert p.status_code == 200 and p.json()["geometry"]["type"] == "Polygon"
    rate_limit._hits.clear()
    body = {**_route_body(), "constraints": {"use_saved_zones": False, "inline_zones": [ZONE]}}
    assert client.post("/api/v1/routes/candidates", json=body).status_code == 200


def test_write_access_disabled(client, monkeypatch):
    monkeypatch.setattr(settings, "write_access", "disabled")
    r = client.post("/api/v1/constraints/exclusion-zones", json=ZONE)
    assert r.status_code == 403 and r.json()["error"]["code"] == "WRITES_DISABLED"


def test_evaluate_with_inline_vessel(client, monkeypatch):
    monkeypatch.setattr(settings, "write_access", "token")
    monkeypatch.setattr(settings, "admin_token", "x" * 32)
    rate_limit._hits.clear()
    r = client.post("/api/v1/routes/evaluate", json={
        "coordinates": [[ORIGIN[0], ORIGIN[1]], [DEST[0], DEST[1]]],
        "vessel": {"name": "My ship", "vessel_type": "container", "service_speed_kn": 18,
                   "ref_speed_kn": 18, "ref_consumption_tpd": 60},
        "departure_time": "2030-01-01T00:00:00Z"})
    assert r.status_code == 200, r.text
    ev = r.json()["evaluations"][0]
    assert ev["duration"]["value"] > 0 and r.json()["vessel"]["id"] == "inline"
    bad = client.post("/api/v1/routes/evaluate", json={"coordinates": [[0, 0], [1, 1]],
                                                      "departure_time": "2030-01-01T00:00:00Z"})
    assert bad.status_code == 422


# ------------------------------------------------------------------ HTTP hygiene
def test_liveness_and_security_headers(client):
    r = client.get("/api/v1/live")
    assert r.status_code == 200 and r.json()["status"] == "alive"
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    h = client.get("/api/v1/health").json()
    assert h["checks"]["engine_state"] in ("starting", "loading", "ready", "failed")


def test_chunked_body_over_limit_is_413(client, monkeypatch):
    monkeypatch.setattr("app.main.settings.max_body_bytes", settings.max_body_bytes)

    def gen():
        chunk = b" " * 65536
        for _ in range(settings.max_body_bytes // 65536 + 2):
            yield chunk

    r = client.post("/api/v1/routes/validate", content=gen(), headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_early_rejections_carry_security_headers(client, monkeypatch):
    """413/429 produced before routing must still carry the security headers (PRI-014)."""
    big = client.post("/api/v1/routes/validate", content=b" " * (settings.max_body_bytes + 1),
                      headers={"Content-Type": "application/json"})
    monkeypatch.setattr(settings, "api_rate_limit_per_minute", 1)
    api_limiter.clear()
    try:
        client.get("/api/v1/ports")
        limited = client.get("/api/v1/ports")
    finally:
        api_limiter.clear()
    for r, code in ((big, 413), (limited, 429)):
        assert r.status_code == code
        assert r.headers["X-Content-Type-Options"] == "nosniff" and r.headers["X-Frame-Options"] == "DENY"
        assert r.headers.get("X-Request-ID")


def test_only_the_actually_shortest_candidate_is_labelled_shortest(client):
    """Refinement can reorder candidates; the label must follow the final distances (PRI-012)."""
    res = client.post("/api/v1/routes/candidates", json={**_route_body(), "max_alternatives": 3}).json()
    cands = res["candidates"]
    assert cands and cands[0]["label"] == "Shortest distance"
    assert [c["label"] for c in cands].count("Shortest distance") == 1
    dists = [c["distance_km"] for c in cands]
    assert dists[0] == min(dists)


def test_unhandled_error_hides_internals(client, world, monkeypatch):
    _, _, engine = world

    def boom(*a, **k):
        raise RuntimeError("secret path /srv/data/xyz")

    monkeypatch.setattr(engine, "generate_candidates", boom)
    rate_limit._hits.clear()
    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.post("/api/v1/routes/candidates", json=_route_body())
    assert r.status_code == 500 and "/srv" not in r.text and r.json()["error"]["code"] == "INTERNAL_ERROR"


def test_debug_endpoint_disabled_in_production_config(client, monkeypatch):
    monkeypatch.setattr(settings, "enable_debug_endpoints", False)
    body = {"origin": {"lon": ORIGIN[0], "lat": ORIGIN[1]}, "destination": {"lon": DEST[0], "lat": DEST[1]}}
    rate_limit._hits.clear()
    assert client.post("/route/debug", json=body).status_code == 404


# ------------------------------------------------------------------ configuration
def test_production_config_problems(monkeypatch):
    s = Settings(environment="production", write_access="open", cors_origins=["*"], admin_token=None)
    msgs = " ".join(s.problems())
    assert "WRITE_ACCESS=open" in msgs and "'*'" in msgs
    s = Settings(environment="production", write_access="token", admin_token="short", cors_origins=[])
    assert any("ADMIN_TOKEN" in p for p in s.problems())
    s = Settings(environment="production", write_access="token", admin_token="y" * 40,
                 cors_origins=["https://voyageiq.example"])
    assert s.problems() == []


# ------------------------------------------------------------------ artifacts
def test_artifact_manifest_roundtrip_and_corruption(tmp_path):
    for name, data in (("water_polygons.parquet", b"p" * 100), ("global_graph.pickle", b"g" * 10),
                       ("global_graph.manifest.json", b"{}")):
        (tmp_path / name).write_bytes(data)
    m = artifacts.build_manifest(tmp_path, "test-1", {"url": "x"})
    (tmp_path / artifacts.MANIFEST_NAME).write_text(json.dumps(m))
    loaded = artifacts.load_manifest(tmp_path / artifacts.MANIFEST_NAME)
    assert artifacts.verify_all(tmp_path, loaded) == []
    (tmp_path / "global_graph.pickle").write_bytes(b"G" * 10)          # same size, different bytes
    probs = artifacts.verify_all(tmp_path, loaded)
    assert len(probs) == 1 and "ARTIFACT_CORRUPT" in probs[0]
    (tmp_path / "global_graph.pickle").unlink()
    assert "ARTIFACT_MISSING" in artifacts.verify_all(tmp_path, loaded)[0]
    (tmp_path / artifacts.MANIFEST_NAME).write_text("{not json")
    with pytest.raises(ArtifactError) as e:
        artifacts.load_manifest(tmp_path / artifacts.MANIFEST_NAME)
    assert e.value.code == "ARTIFACT_MANIFEST_INVALID"


def _graph_on_disk(world, tmp_path):
    from app.routing.global_graph import GlobalRoutingGraph
    si, built, _ = world
    path = tmp_path / "global_graph.pickle"
    g = GlobalRoutingGraph(cache_path=path, grid_step_deg=built.grid_step_deg, spatial=si,
                           lat_range=built.lat_range, dataset_fingerprint="synthetic", passages=built.passages)
    return g, path


def test_graph_cache_missing_corrupt_and_stale(world, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "verify_artifacts", "off")
    g, path = _graph_on_disk(world, tmp_path)
    with pytest.raises(ArtifactError) as e:
        g.load_or_build(allow_build=False)
    assert e.value.code == "GRAPH_CACHE_MISSING"
    g.load_or_build(allow_build=True)                 # builds and writes cache atomically
    assert path.exists() and g.manifest_path.exists() and not path.with_suffix(".pickle.tmp").exists()

    g2, _ = _graph_on_disk(world, tmp_path)
    assert g2.load_or_build(allow_build=False).number_of_nodes() == g.graph.number_of_nodes()

    path.write_bytes(b"\x80\x04garbage")                # corrupted pickle
    g3, _ = _graph_on_disk(world, tmp_path)
    with pytest.raises(ArtifactError) as e:
        g3.load_or_build(allow_build=False)
    assert e.value.code == "GRAPH_CACHE_CORRUPT"

    with open(path, "wb") as f:                          # valid pickle of the wrong thing
        pickle.dump(nx.Graph(), f)
    with pytest.raises(ArtifactError) as e:
        _graph_on_disk(world, tmp_path)[0].load_or_build(allow_build=False)
    assert e.value.code == "GRAPH_CACHE_CORRUPT"

    g4, _ = _graph_on_disk(world, tmp_path)
    g4._dataset_fingerprint = "different-dataset"
    with pytest.raises(ArtifactError) as e:
        g4.load_or_build(allow_build=False)
    assert e.value.code == "GRAPH_CACHE_STALE"


def test_graph_pickle_not_loaded_when_checksum_fails(world, tmp_path, monkeypatch):
    g, path = _graph_on_disk(world, tmp_path)
    g.load_or_build(allow_build=True)
    m = artifacts.build_manifest(tmp_path, "t", {}, files=("global_graph.pickle", "global_graph.manifest.json"))
    (tmp_path / artifacts.MANIFEST_NAME).write_text(json.dumps(m))
    monkeypatch.setattr(settings, "verify_artifacts", "graph")
    monkeypatch.setattr(settings, "global_graph_cache_path", path)
    monkeypatch.setattr(settings, "artifact_manifest_path", tmp_path / artifacts.MANIFEST_NAME)
    assert _graph_on_disk(world, tmp_path)[0].load_or_build(allow_build=False).number_of_nodes() > 0
    data = bytearray(path.read_bytes())
    data[-2] ^= 0xFF                                      # tamper, same size
    path.write_bytes(bytes(data))
    loaded = []
    monkeypatch.setattr(pickle, "load", lambda f: loaded.append(1))
    with pytest.raises(ArtifactError) as e:
        _graph_on_disk(world, tmp_path)[0].load_or_build(allow_build=False)
    assert e.value.code == "ARTIFACT_CORRUPT" and not loaded
    (tmp_path / artifacts.MANIFEST_NAME).unlink()
    with pytest.raises(ArtifactError) as e:
        _graph_on_disk(world, tmp_path)[0].load_or_build(allow_build=False)
    assert e.value.code == "ARTIFACT_MANIFEST_MISSING"


def test_water_polygons_missing_and_unreadable(tmp_path, monkeypatch):
    from app.geo.data_loader import WaterDataLoader
    monkeypatch.setattr(settings, "allow_shapefile_fallback", False)
    with pytest.raises(ArtifactError) as e:
        WaterDataLoader(tmp_path / "none.shp", tmp_path / "none.parquet").load()
    assert e.value.code == "WATER_POLYGONS_MISSING"
    bad = tmp_path / "water_polygons.parquet"
    bad.write_bytes(b"PAR1 truncated garbage")
    with pytest.raises(ArtifactError) as e:
        WaterDataLoader(tmp_path / "none.shp", bad).load()
    assert e.value.code == "WATER_POLYGONS_UNREADABLE"


def test_preload_failure_is_reported_not_crashing(monkeypatch):
    import app.main as main
    from app.core.status import engine_status

    def fail():
        raise ArtifactError("WATER_POLYGONS_MISSING", "/secret/path missing")

    monkeypatch.setattr(main.data_loader, "load", fail)
    main._preload()
    assert engine_status.state == "failed" and engine_status.reason_code == "WATER_POLYGONS_MISSING"
    engine_status.set("starting")


# ------------------------------------------------------------------ fair share (PRI-001)
def test_client_quota_limits_concurrency_and_compute_time():
    q = ClientComputeQuota(lambda: 10.0, lambda: 1, window_s=600)
    q.acquire("a", now=0)
    with pytest.raises(RateLimitExceeded) as e:
        q.acquire("a", now=1)                      # one in flight per client
    assert e.value.scope == "route concurrency"
    q.acquire("b", now=1)                          # other clients are unaffected
    q.release("b", 1.0, now=2)
    q.release("a", 9.5, now=10)
    q.acquire("a", now=11)                         # 9.5 s used < 10 s
    q.release("a", 1.0, now=12)
    with pytest.raises(RateLimitExceeded) as e:
        q.acquire("a", now=13)                     # 10.5 s used >= 10 s
    assert e.value.scope == "route compute time"
    assert e.value.retry_after_s == 597            # the 9.5 s entry (t=10) leaves the window at t=610
    q.acquire("a", now=611)                        # back under quota once old usage expires
    q.acquire("b", now=611)


def test_gate_meters_only_time_holding_the_engine():
    gate = ComputeGate(max_waiting=4, wait_timeout_s=5)
    holding, release = threading.Event(), threading.Event()

    def holder():
        with gate.slot():
            holding.set()
            release.wait(5)

    t = threading.Thread(target=holder)
    t.start()
    holding.wait(5)
    threading.Timer(0.3, release.set).start()
    meter = []
    token = compute_meter.set(meter)
    try:
        with gate.slot():                          # waits ~0.3 s for the holder, then computes ~0.05 s
            time.sleep(0.05)
    finally:
        compute_meter.reset(token)
    t.join()
    assert len(meter) == 1 and 0.04 < meter[0] < 0.25


def test_api_charges_compute_time_and_enforces_per_client_limits(client, monkeypatch):
    compute_quota.clear()
    rate_limit._hits.clear()
    monkeypatch.setattr(settings, "route_client_compute_s_per_10min", 1000.0)
    r = client.post("/api/v1/routes/candidates", json=_route_body())
    assert r.status_code == 200
    used = sum(s for _, s in compute_quota._used["testclient"])
    assert 0 < used < 60                           # the request context reached the gate in the worker thread

    compute_quota.acquire("testclient")            # a computation of this client is still running
    try:
        r = client.post("/api/v1/routes/candidates", json=_route_body())
        assert r.status_code == 429
        assert r.json()["error"]["details"]["scope"] == "route concurrency"
    finally:
        compute_quota.release("testclient", 0.0)

    compute_quota.release("testclient", 2000.0)    # pretend this client already used its share
    compute_quota._in_flight.clear()
    r = client.post("/api/v1/routes/candidates", json=_route_body())
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0
    assert r.json()["error"]["details"]["scope"] == "route compute time"
    compute_quota.clear()


def test_ipv6_clients_share_a_key_per_64():
    class R:
        def __init__(self, host):
            self.client = type("C", (), {"host": host})()
    assert client_ip(R("2001:db8:1:2::1")) == client_ip(R("2001:db8:1:2:ffff::9")) == "2001:db8:1:2::/64"
    assert client_ip(R("2001:db8:1:3::1")) != client_ip(R("2001:db8:1:2::1"))
    assert client_ip(R("::ffff:203.0.113.7")) == "203.0.113.7"
    assert client_ip(R("203.0.113.7")) == "203.0.113.7"


def test_sub_budget_gives_up_on_a_step_but_not_the_request():
    with ComputeBudget(5.0).active():
        with pytest.raises(SubBudgetExceeded):
            with ComputeBudget.limited(0.01, "step"):
                time.sleep(0.02)
                ComputeBudget.check("step")
        ComputeBudget.check("after")               # the request's own budget is intact and restored
        assert ComputeBudget.remaining() > 4
    with ComputeBudget(0.01).active():             # overall deadline binding: plain BudgetExceeded
        with pytest.raises(BudgetExceeded):
            with ComputeBudget.limited(10.0, "step"):
                time.sleep(0.02)
                ComputeBudget.check("step")


def test_validate_rejects_absurdly_long_polylines(client):
    rate_limit._hits.clear()
    zigzag = [[-170.0 if i % 2 else 170.0, 0.0] for i in range(200)]    # ~6.6 million km back and forth
    r = client.post("/api/v1/routes/validate", json={"coordinates": zigzag})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_GEOMETRY"
    assert r.json()["error"]["details"]["max_km"] == 200_000
    assert client.get("/api/v1/meta").json()["limits"]["max_validate_km"] == 200_000


# ------------------------------------------------------------------ bounded memory (PRI-003)
def test_gate_exit_hooks_run_while_holding_the_gate():
    gate = ComputeGate()
    seen = []
    gate.add_exit_hook(lambda: seen.append(gate.busy))
    gate.add_exit_hook(lambda: 1 / 0)                 # a failing hook never fails the request
    with gate.slot():
        with gate.slot():                              # re-entrant inner slot: hooks only after the outermost
            pass
        assert seen == []
    assert seen == [True]


def test_prepared_index_reset_keeps_answers_identical():
    from shapely.geometry import box
    from app.geo.spatial_index import SpatialIndex
    si = SpatialIndex.from_geometries([box(0, 0, 10, 10), box(10, 0, 20, 10)])
    before = [si.segment_in_water_exact((1, 1), (19, 9)), si.segment_in_water_exact((1, 1), (25, 9))]
    assert si.relieve_memory(threshold_mb=1) is True and si.memory_resets == 1
    assert [si.segment_in_water_exact((1, 1), (19, 9)), si.segment_in_water_exact((1, 1), (25, 9))] == before
    assert si.relieve_memory(threshold_mb=10 ** 9) is False
    assert si.relieve_memory(threshold_mb=0) is False
