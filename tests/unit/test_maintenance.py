"""Route-set retention and row cap (app/services/maintenance.py)."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.db.base import Database
from app.db.models import RouteSetRow, RouteVersionRow, VoyageRow
from app.services.maintenance import prune_route_sets

NOW = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)


def _db(tmp_path):
    db = Database(f"sqlite:///{tmp_path / 'm.db'}")
    db.upgrade()                               # real migrations, incl. the 0004 index
    return db


def _set(s, sid, age_h):
    s.add(RouteSetRow(id=sid, kind="candidates", status="ok", request={}, request_hash="h", versions={}, result={},
                      created_at=NOW - timedelta(hours=age_h)))


def _ids(s):
    return sorted(s.execute(select(RouteSetRow.id)).scalars())


def _reference(s, sid):
    s.add(VoyageRow(id="v1", name="voyage"))
    s.flush()
    s.add(RouteVersionRow(voyage_id="v1", version=1, source_route_set_id=sid, label="kept",
                          coordinates=[[0, 0], [1, 1]], distance_km=157.0, validation={}, engine_versions={}))


def test_retention_keeps_recent_and_referenced_sets(tmp_path):
    db = _db(tmp_path)
    with db.SessionLocal() as s:
        _set(s, "old", 100), _set(s, "old_ref", 100), _set(s, "new", 1)
        _reference(s, "old_ref")
        s.commit()
        assert prune_route_sets(s, 72, now=NOW) == 1
        assert _ids(s) == ["new", "old_ref"]
        assert prune_route_sets(s, 0, now=NOW) == 0          # retention disabled, no cap: nothing pruned


def test_row_cap_prunes_oldest_unreferenced_first(tmp_path):
    db = _db(tmp_path)
    with db.SessionLocal() as s:
        for i in range(6):
            _set(s, f"s{i}", age_h=10 - i)                    # s0 oldest ... s5 newest, all within retention
        _reference(s, "s0")
        s.commit()
        assert prune_route_sets(s, 72, now=NOW, max_rows=3) == 3
        assert _ids(s) == ["s0", "s4", "s5"]                  # referenced s0 survives; s1-s3 went first
