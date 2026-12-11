"""QA priority 6: migrations, audit events, voyage approval workflow and route-version immutability."""
import os
import subprocess
import sys
from pathlib import Path

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect

from app.db import models  # noqa: F401
from app.db.base import ALEMBIC_INI, Base

REPO = Path(__file__).resolve().parents[2]
TABLES = {"constraint_events", "exclusion_zones", "route_sets", "route_versions", "vessels", "voyage_events",
          "voyages"}


def _cfg(url):
    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    cfg.set_main_option("sqlalchemy.url", url)
    return cfg


def test_migrations_up_down_up_and_no_model_drift(tmp_path):
    url = f"sqlite:///{tmp_path / 'm.db'}"
    eng = create_engine(url)
    command.upgrade(_cfg(url), "head")
    assert set(inspect(eng).get_table_names()) == TABLES | {"alembic_version"}
    with eng.connect() as conn:
        assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
    command.downgrade(_cfg(url), "base")
    assert set(inspect(eng).get_table_names()) == {"alembic_version"}
    command.upgrade(_cfg(url), "head")
    assert TABLES <= set(inspect(eng).get_table_names())


def test_alembic_cli_uses_env_database_url(tmp_path):
    db = tmp_path / "cli.db"
    env = {**os.environ, "VOYAGEIQ_DATABASE_URL": f"sqlite:///{db}"}
    alembic = [sys.executable, "-m", "alembic", "-c", str(REPO / "alembic.ini")]
    for args in (["upgrade", "head"], ["downgrade", "base"]):
        p = subprocess.run(alembic + args, cwd=REPO, env=env, capture_output=True, text=True, timeout=60)
        assert p.returncode == 0, p.stderr[-2000:]
    assert set(inspect(create_engine(f"sqlite:///{db}")).get_table_names()) == {"alembic_version"}


def test_zone_audit_trail_records_before_after_actor_and_request_id(client):
    hdr = {"X-Actor": "qa", "X-Request-ID": "qa-audit-1"}
    z = client.post("/api/v1/constraints/exclusion-zones", headers=hdr,
                    json={"name": "a", "kind": "circle", "center": [30, 30], "radius_km": 10}).json()
    zid = z["id"]
    client.patch(f"/api/v1/constraints/exclusion-zones/{zid}", headers={**hdr, "X-Request-ID": "qa-audit-2"},
                 json={"geometry": {"kind": "polygon", "coordinates": [[30, 30], [31, 30], [31, 31]]}})
    bad = client.patch(f"/api/v1/constraints/exclusion-zones/{zid}",
                       json={"valid_from": "2030-01-02T00:00:00Z", "valid_to": "2030-01-01T00:00:00Z"})
    assert bad.status_code == 422                                             # refused, and no event written
    client.delete(f"/api/v1/constraints/exclusion-zones/{zid}", headers={**hdr, "X-Request-ID": "qa-audit-3"})
    ev = client.get(f"/api/v1/constraints/exclusion-zones/{zid}/events").json()
    assert [e["event_type"] for e in ev] == ["created", "updated", "deleted"]
    assert [e["request_id"] for e in ev] == ["qa-audit-1", "qa-audit-2", "qa-audit-3"]
    assert all(e["actor"] == "unverified:qa" for e in ev)
    assert ev[0]["before"] is None and ev[2]["after"] is None
    assert ev[1]["before"]["kind"] == "circle" and ev[1]["after"]["kind"] == "polygon"
    assert zid not in [x["id"] for x in client.get("/api/v1/constraints/exclusion-zones").json()]


def _voyage(client, coords=None, **kw):
    route = {"coordinates": coords or [[-20, 30], [20, 30]]}
    r = client.post("/api/v1/voyages", json={"name": "qa", "route": route, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def test_voyage_state_machine(client):
    v = _voyage(client)
    vid = v["id"]
    post = lambda action, body=None: client.post(f"/api/v1/voyages/{vid}/{action}", json=body or {})  # noqa: E731
    assert post("approve", {"acknowledge_limitations": True}).json()["error"]["code"] == "INVALID_STATE"
    assert post("reject", {"comment": "x"}).json()["error"]["code"] == "INVALID_STATE"
    assert post("submit").json()["status"] == "pending_review"
    assert post("submit").json()["error"]["code"] == "INVALID_STATE"
    assert post("reject", {"comment": "  "}).status_code == 422
    assert post("reject", {"comment": "too close to TSS"}).json()["status"] == "rejected"
    assert post("submit").json()["status"] == "pending_review"                   # rejected → resubmit
    assert post("approve", {"acknowledge_limitations": False}).json()["error"]["code"] == "ACKNOWLEDGEMENT_REQUIRED"
    ok = post("approve", {"acknowledge_limitations": True})
    assert ok.json()["status"] == "approved"
    assert post("submit").json()["error"]["code"] == "INVALID_STATE"
    # a new version on an approved voyage re-opens review and records the superseded approval
    nv = client.post(f"/api/v1/voyages/{vid}/route-versions", json={"coordinates": [[-20, 31], [20, 31]]}).json()
    assert nv["status"] == "draft" and nv["current_version"] == 2
    assert "approval_superseded" in [e["event_type"] for e in nv["events"]]


def test_invalid_route_cannot_be_submitted(client):
    v = _voyage(client, coords=[[-20, 10], [20, 10]])                           # crosses LAND_N
    assert v["route_versions"][0]["validation"]["is_valid"] is False
    r = client.post(f"/api/v1/voyages/{v['id']}/submit", json={})
    assert r.status_code == 409 and r.json()["error"]["code"] == "ROUTE_NO_LONGER_VALID"


def test_route_versions_are_immutable(client):
    v = _voyage(client)
    vid = v["id"]
    v1 = v["route_versions"][0]
    client.post(f"/api/v1/voyages/{vid}/route-versions", json={"coordinates": [[-20, 32], [20, 32]]})
    for m in ("put", "patch", "delete"):
        assert getattr(client, m)(f"/api/v1/voyages/{vid}/route-versions").status_code == 405
        assert getattr(client, m)(f"/api/v1/voyages/{vid}/route-versions/1").status_code in (404, 405)
    after = client.get(f"/api/v1/voyages/{vid}").json()["route_versions"]
    assert [x["version"] for x in after] == [1, 2]
    assert after[0]["coordinates"] == v1["coordinates"] and after[0]["validation"] == v1["validation"]


def test_approval_revalidates_against_zones_created_after_submit(client):
    v = _voyage(client, coords=[[-20, 0], [20, 0]])                             # through the canal
    vid = v["id"]
    client.post(f"/api/v1/voyages/{vid}/submit", json={})
    z = client.post("/api/v1/constraints/exclusion-zones",
                    json={"name": "closure", "kind": "circle", "center": [0, 0], "radius_km": 100}).json()
    try:
        r = client.post(f"/api/v1/voyages/{vid}/approve", json={"acknowledge_limitations": True})
        assert r.status_code == 409 and r.json()["error"]["code"] == "ROUTE_NO_LONGER_VALID"
        assert z["id"] in r.json()["error"]["details"]["applied_zone_ids"]
        assert client.get(f"/api/v1/voyages/{vid}").json()["status"] == "pending_review"
    finally:
        client.delete(f"/api/v1/constraints/exclusion-zones/{z['id']}")


def test_approval_considers_zones_effective_during_the_voyage(client):
    v = _voyage(client, coords=[[-20, 0], [20, 0]], departure_time="2031-01-01T00:00:00Z")
    vid = v["id"]
    z = client.post("/api/v1/constraints/exclusion-zones",
                    json={"name": "future closure", "kind": "circle", "center": [0, 0], "radius_km": 100,
                          "valid_from": "2031-01-01T06:00:00Z", "valid_to": "2031-01-03T00:00:00Z"}).json()
    try:
        client.post(f"/api/v1/voyages/{vid}/submit", json={})
        r = client.post(f"/api/v1/voyages/{vid}/approve", json={"acknowledge_limitations": True})
        assert r.status_code == 409
    finally:
        client.delete(f"/api/v1/constraints/exclusion-zones/{z['id']}")


def test_voyage_departure_time_round_trips_as_same_instant(client):
    from datetime import datetime, timezone
    v = _voyage(client, departure_time="2027-01-01T10:00:00+05:00")
    got = client.get(f"/api/v1/voyages/{v['id']}").json()["departure_time"]
    dt = datetime.fromisoformat(got)
    assert dt.tzinfo is not None and dt == datetime(2027, 1, 1, 5, 0, tzinfo=timezone.utc)
