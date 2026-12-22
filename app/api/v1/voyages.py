"""/api/v1/voyages — voyages, immutable route versions and the human-review approval workflow (Phase 4).

Rules:
  * Route versions are append-only; a new geometry always creates a new version.
  * A version is re-validated against the zones effective *now* when submitted and again when approved;
    approval is refused (ROUTE_NO_LONGER_VALID) if it now crosses land or an active exclusion zone.
  * Approval requires an explicit acknowledgement of the data limitations (not a certified passage plan).
  * Until Phase 6 auth, actor identity is an unverified header; approvals record that fact.
"""
from datetime import datetime, timedelta, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.core.security import require_write_access
from app.api.v1.router import ERR, actor_of, ensure_ready, get_engine, request_id_of
from app.api.v1.schemas import ConstraintSelection, LonLatPair
from app.db.base import get_session
from app.db.models import RouteSetRow, RouteVersionRow, VesselRow, VoyageEventRow, VoyageRow
from app.geo.geometry import route_total_distance_km
from app.routing.engine import DATA_LIMITATIONS, RouteEngine
from app.services.zone_service import ZoneService

# Voyages and their approval workflow are operator records: every endpoint needs write access
# (open in development; an operator token on public deployments).
router = APIRouter(prefix="/api/v1/voyages", tags=["voyages"], responses=ERR,
                   dependencies=[Depends(require_write_access)])


class RouteRef(BaseModel):
    route_set_id: Optional[str] = None
    candidate_id: Optional[str] = None
    coordinates: Optional[List[LonLatPair]] = Field(default=None, min_length=2, max_length=20000)
    label: Optional[str] = Field(default=None, max_length=200)
    reason: str = Field(default="", max_length=2000)


class VoyageCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    vessel_id: Optional[str] = None
    departure_time: Optional[datetime] = None
    route: RouteRef


class Decision(BaseModel):
    comment: str = Field(default="", max_length=4000)
    acknowledge_limitations: bool = False


def _now():
    return datetime.now(timezone.utc)


def _resolve(db: Session, ref: RouteRef):
    if ref.route_set_id:
        rs = db.get(RouteSetRow, ref.route_set_id)
        if rs is None:
            raise ApiError(404, "NOT_FOUND", f"Route set '{ref.route_set_id}' not found.")
        cands = rs.result.get("candidates", [])
        match = [c for c in cands if c["id"] == ref.candidate_id] if ref.candidate_id else cands[:1]
        if not match:
            raise ApiError(404, "NOT_FOUND", "Candidate not found in that route set.")
        c = match[0]
        return c["coordinates"], ref.label or c["label"], rs.id, c["id"]
    if ref.coordinates and len(ref.coordinates) >= 2:
        return ref.coordinates, ref.label or "Custom route", None, None
    raise ApiError(422, "VALIDATION_ERROR", "Route reference needs route_set_id (+candidate_id) or coordinates.")


WINDOW_FALLBACK_SPEED_KN = 6.0   # deliberately slow → longer, more conservative voyage window


def voyage_window(db: Session, voyage: Optional[VoyageRow], coords):
    """[start, end) during which the voyage may be on this route. Start = departure (or now, if absent/past);
    end = start + distance / speed (vessel service speed, else a conservative 6 kn)."""
    now = _now()
    dep = voyage.departure_time if voyage is not None else None
    if dep is not None and dep.tzinfo is None:
        dep = dep.replace(tzinfo=timezone.utc)
    start = dep if dep is not None and dep > now else now
    speed = WINDOW_FALLBACK_SPEED_KN
    if voyage is not None and voyage.vessel_id:
        vessel = db.get(VesselRow, voyage.vessel_id)
        if vessel is not None:
            speed = min(vessel.service_speed_kn, 40.0)
    hours = route_total_distance_km([tuple(p) for p in coords]) / (speed * 1.852)
    return start, start + timedelta(hours=hours)


def _validate_now(db: Session, engine: RouteEngine, coords, voyage: Optional[VoyageRow] = None):
    """Validate against every zone in force at any time during the voyage window (QA-008)."""
    constraints = ZoneService(db).constraint_set(ConstraintSelection(), window=voyage_window(db, voyage, coords))
    report = engine.validate([tuple(p) for p in coords], constraints)
    return report, constraints


def _add_version(db, engine, voyage: VoyageRow, ref: RouteRef, actor, rid) -> RouteVersionRow:
    coords, label, rs_id, cand_id = _resolve(db, ref)
    report, constraints = _validate_now(db, engine, coords, voyage)
    voyage.current_version += 1
    v = RouteVersionRow(voyage_id=voyage.id, version=voyage.current_version, source_route_set_id=rs_id,
                        source_candidate_id=cand_id, label=label, coordinates=coords,
                        distance_km=round(route_total_distance_km([tuple(p) for p in coords]), 2),
                        validation=_json(report), constraint_fingerprint=constraints.fingerprint(),
                        engine_versions=engine.versions(), reason=ref.reason, created_by=actor)
    db.add(v)
    voyage.status = "draft"
    voyage.updated_at = _now()
    db.add(VoyageEventRow(voyage_id=voyage.id, event_type="version_added", version=v.version, actor=actor,
                          comment=ref.reason, request_id=rid,
                          details={"is_valid": report["is_valid"], "label": label}))
    return v


def _json(obj):
    import json
    return json.loads(json.dumps(obj, default=str))


def _voyage(db: Session, vid: str) -> VoyageRow:
    v = db.get(VoyageRow, vid)
    if v is None:
        raise ApiError(404, "NOT_FOUND", f"Voyage '{vid}' not found.")
    return v


def _out(db: Session, v: VoyageRow, full: bool = True) -> dict:
    d = {"id": v.id, "name": v.name, "vessel_id": v.vessel_id, "status": v.status,
         "current_version": v.current_version, "departure_time": v.departure_time, "created_by": v.created_by,
         "created_at": v.created_at, "updated_at": v.updated_at}
    if full:
        vers = db.scalars(select(RouteVersionRow).where(RouteVersionRow.voyage_id == v.id)
                          .order_by(RouteVersionRow.version)).all()
        evs = db.scalars(select(VoyageEventRow).where(VoyageEventRow.voyage_id == v.id)
                         .order_by(VoyageEventRow.at)).all()
        d["route_versions"] = [{c: getattr(r, c) for c in (
            "version", "label", "coordinates", "distance_km", "validation", "constraint_fingerprint",
            "engine_versions", "source_route_set_id", "source_candidate_id", "reason", "created_by", "created_at")}
            for r in vers]
        d["events"] = [{c: getattr(e, c) for c in ("event_type", "version", "actor", "comment", "details", "at")}
                       for e in evs]
        d["data_limitations"] = DATA_LIMITATIONS
    return d


@router.post("", status_code=201)
def create_voyage(body: VoyageCreate, request: Request, db: Session = Depends(get_session),
                  engine: RouteEngine = Depends(get_engine)):
    ensure_ready(engine)
    if body.vessel_id and db.get(VesselRow, body.vessel_id) is None:
        raise ApiError(404, "NOT_FOUND", f"Vessel '{body.vessel_id}' not found.")
    actor, rid = actor_of(request), request_id_of(request)
    v = VoyageRow(name=body.name, vessel_id=body.vessel_id, departure_time=body.departure_time, created_by=actor)
    db.add(v)
    db.flush()
    db.add(VoyageEventRow(voyage_id=v.id, event_type="created", actor=actor, request_id=rid))
    _add_version(db, engine, v, body.route, actor, rid)
    db.commit()
    return _out(db, v)


@router.get("")
def list_voyages(status: Optional[Literal["draft", "pending_review", "approved", "rejected"]] = None,
                 db: Session = Depends(get_session)):
    q = select(VoyageRow).order_by(VoyageRow.created_at.desc())
    if status:
        q = q.where(VoyageRow.status == status)
    return [_out(db, v, full=False) for v in db.scalars(q)]


@router.get("/{voyage_id}")
def get_voyage(voyage_id: str, db: Session = Depends(get_session)):
    return _out(db, _voyage(db, voyage_id))


@router.post("/{voyage_id}/route-versions", status_code=201)
def add_version(voyage_id: str, body: RouteRef, request: Request, db: Session = Depends(get_session),
                engine: RouteEngine = Depends(get_engine)):
    ensure_ready(engine)
    v = _voyage(db, voyage_id)
    if v.status == "approved":
        # Changing an approved plan reopens review rather than silently altering what was approved.
        db.add(VoyageEventRow(voyage_id=v.id, event_type="approval_superseded", version=v.current_version,
                              actor=actor_of(request), request_id=request_id_of(request)))
    _add_version(db, engine, v, body, actor_of(request), request_id_of(request))
    db.commit()
    return _out(db, v)


def _current(db, v) -> RouteVersionRow:
    return db.scalars(select(RouteVersionRow).where(RouteVersionRow.voyage_id == v.id,
                                                    RouteVersionRow.version == v.current_version)).one()


def _require_valid(db, engine, v):
    cur = _current(db, v)
    report, constraints = _validate_now(db, engine, cur.coordinates, v)
    if not report["is_valid"]:
        raise ApiError(409, "ROUTE_NO_LONGER_VALID",
                       "The current route version fails validation under the constraints effective now "
                       "(land or an active exclusion zone). Add a new route version (e.g. via reroute).",
                       {"version": cur.version, "invalid_segments": _json(report["invalid_segments"][:10]),
                        "applied_zone_ids": [z.id for z in constraints.zones]})
    return cur, report


@router.post("/{voyage_id}/submit")
def submit(voyage_id: str, body: Decision, request: Request, db: Session = Depends(get_session),
           engine: RouteEngine = Depends(get_engine)):
    ensure_ready(engine)
    v = _voyage(db, voyage_id)
    if v.status not in ("draft", "rejected"):
        raise ApiError(409, "INVALID_STATE", f"Voyage is '{v.status}'; only draft or rejected voyages can be submitted.")
    cur, _ = _require_valid(db, engine, v)
    v.status = "pending_review"
    db.add(VoyageEventRow(voyage_id=v.id, event_type="submitted", version=cur.version, actor=actor_of(request),
                          comment=body.comment, request_id=request_id_of(request)))
    db.commit()
    return _out(db, v)


@router.post("/{voyage_id}/approve")
def approve(voyage_id: str, body: Decision, request: Request, db: Session = Depends(get_session),
            engine: RouteEngine = Depends(get_engine)):
    ensure_ready(engine)
    v = _voyage(db, voyage_id)
    if v.status != "pending_review":
        raise ApiError(409, "INVALID_STATE", f"Voyage is '{v.status}'; only pending_review voyages can be approved.")
    if not body.acknowledge_limitations:
        raise ApiError(422, "ACKNOWLEDGEMENT_REQUIRED",
                       "Approval requires acknowledging that routes are decision support on non-authoritative data "
                       "and must be checked against official charts and publications.",
                       {"data_limitations": DATA_LIMITATIONS})
    actor = actor_of(request)
    submitted_by = db.scalars(select(VoyageEventRow.actor).where(
        VoyageEventRow.voyage_id == v.id, VoyageEventRow.event_type == "submitted")
        .order_by(VoyageEventRow.at.desc())).first()
    cur, report = _require_valid(db, engine, v)
    v.status = "approved"
    db.add(VoyageEventRow(voyage_id=v.id, event_type="approved", version=cur.version, actor=actor,
                          comment=body.comment, request_id=request_id_of(request),
                          details={"identity_verified": False,
                                   "same_actor_as_submitter": actor == submitted_by,
                                   "validated_at": _now().isoformat(),
                                   "validator_version": report.get("validator_version")}))
    db.commit()
    return _out(db, v)


@router.post("/{voyage_id}/reject")
def reject(voyage_id: str, body: Decision, request: Request, db: Session = Depends(get_session)):
    v = _voyage(db, voyage_id)
    if v.status != "pending_review":
        raise ApiError(409, "INVALID_STATE", f"Voyage is '{v.status}'; only pending_review voyages can be rejected.")
    if not body.comment.strip():
        raise ApiError(422, "VALIDATION_ERROR", "A rejection needs a comment explaining why.")
    v.status = "rejected"
    db.add(VoyageEventRow(voyage_id=v.id, event_type="rejected", version=v.current_version, actor=actor_of(request),
                          comment=body.comment, request_id=request_id_of(request)))
    db.commit()
    return _out(db, v)
