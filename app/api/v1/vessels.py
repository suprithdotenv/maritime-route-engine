"""/api/v1 vessels and route evaluation (Phase 3 deterministic baselines)."""
from datetime import datetime, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.api.v1.environment import get_environment
from app.api.v1.router import ERR, rate_limit
from app.core.security import require_write_access
from app.api.v1.schemas import LonLatPair
from app.db.base import get_session
from app.db.models import RouteSetRow, VesselRow
from app.environment.service import EnvironmentService
from app.geo.geometry import route_total_distance_km
from app.predictions.baselines import CO2_FACTORS, estimate_eta, estimate_fuel

router = APIRouter(prefix="/api/v1", responses=ERR)
VESSEL_TYPES = ("container", "bulk_carrier", "tanker", "lng_carrier", "general_cargo", "ro_ro", "passenger", "other")


class VesselIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    vessel_type: Literal[VESSEL_TYPES]  # type: ignore[valid-type]
    imo_number: Optional[str] = None
    dwt_t: Optional[float] = Field(default=None, gt=0, le=600000)
    length_m: Optional[float] = Field(default=None, gt=0, le=500)
    beam_m: Optional[float] = Field(default=None, gt=0, le=80)
    design_draft_m: Optional[float] = Field(default=None, gt=0, le=30)
    service_speed_kn: float = Field(..., gt=0, le=40)
    ref_speed_kn: Optional[float] = Field(default=None, gt=0, le=40)
    ref_consumption_tpd: Optional[float] = Field(default=None, gt=0, le=500)
    fuel_type: str = Field(default="VLSFO")
    data_source: str = Field(default="user-entered", max_length=200)

    @field_validator("imo_number")
    @classmethod
    def _imo(cls, v):
        if v is None or v == "":
            return None
        if len(v) != 7 or not v.isdigit():
            raise ValueError("IMO number must be 7 digits.")
        d = [int(c) for c in v]
        if sum(d[i] * (7 - i) for i in range(6)) % 10 != d[6]:
            raise ValueError("IMO number check digit is invalid.")
        return v

    @field_validator("fuel_type")
    @classmethod
    def _fuel(cls, v):
        if v.upper() not in CO2_FACTORS:
            raise ValueError(f"fuel_type must be one of {sorted(CO2_FACTORS)}")
        return v.upper()


class VesselOut(VesselIn):
    id: str
    created_at: datetime
    updated_at: datetime


def _out(r: VesselRow) -> dict:
    return {c: getattr(r, c) for c in VesselOut.model_fields}


def _get(db: Session, vid: str) -> VesselRow:
    r = db.get(VesselRow, vid)
    if r is None:
        raise ApiError(404, "NOT_FOUND", f"Vessel '{vid}' not found.")
    return r


@router.get("/vessels", response_model=List[VesselOut], tags=["vessels"])
def list_vessels(db: Session = Depends(get_session)):
    return [_out(r) for r in db.scalars(select(VesselRow).order_by(VesselRow.created_at))]


@router.post("/vessels", response_model=VesselOut, status_code=201, tags=["vessels"],
             dependencies=[Depends(require_write_access)])
def create_vessel(body: VesselIn, db: Session = Depends(get_session)):
    r = VesselRow(**body.model_dump())
    db.add(r)
    db.commit()
    return _out(r)


@router.get("/vessels/{vessel_id}", response_model=VesselOut, tags=["vessels"])
def get_vessel(vessel_id: str, db: Session = Depends(get_session)):
    return _out(_get(db, vessel_id))


@router.put("/vessels/{vessel_id}", response_model=VesselOut, tags=["vessels"],
             dependencies=[Depends(require_write_access)])
def update_vessel(vessel_id: str, body: VesselIn, db: Session = Depends(get_session)):
    r = _get(db, vessel_id)
    for k, v in body.model_dump().items():
        setattr(r, k, v)
    r.updated_at = datetime.now(timezone.utc)
    db.commit()
    return _out(r)


@router.delete("/vessels/{vessel_id}", status_code=204, tags=["vessels"],
             dependencies=[Depends(require_write_access)])
def delete_vessel(vessel_id: str, db: Session = Depends(get_session)):
    from app.db.models import VoyageRow
    v = _get(db, vessel_id)
    if db.scalars(select(VoyageRow.id).where(VoyageRow.vessel_id == vessel_id)).first():
        raise ApiError(409, "CONFLICT", "Vessel is referenced by one or more voyages and cannot be deleted.")
    db.delete(v)
    db.commit()
    return Response(status_code=204)


class EvaluateRequest(BaseModel):
    route_set_id: Optional[str] = None
    candidate_ids: Optional[List[str]] = None
    coordinates: Optional[List[LonLatPair]] = Field(default=None, min_length=2, max_length=20000)
    vessel_id: Optional[str] = None
    vessel: Optional[VesselIn] = Field(default=None, description="Unsaved vessel profile (alternative to vessel_id)")
    speed_kn: Optional[float] = Field(default=None, gt=0, le=40)
    departure_time: datetime
    include_conditions: bool = False

    @model_validator(mode="after")
    def _one_vessel(self):
        if (self.vessel_id is None) == (self.vessel is None):
            raise ValueError("Provide exactly one of vessel_id or vessel.")
        return self


class _InlineVessel:
    """Duck-typed stand-in for VesselRow built from an unsaved VesselIn."""

    def __init__(self, v: VesselIn):
        now = datetime.now(timezone.utc)
        for k, val in v.model_dump().items():
            setattr(self, k, val)
        self.id, self.created_at, self.updated_at = "inline", now, now


@router.post("/routes/evaluate", tags=["routes"], dependencies=[Depends(rate_limit)])
def evaluate(body: EvaluateRequest, db: Session = Depends(get_session),
             env: EnvironmentService = Depends(get_environment)):
    """Estimate duration/ETA, fuel and CO2 per route using deterministic, documented baselines."""
    vessel = _get(db, body.vessel_id) if body.vessel_id else _InlineVessel(body.vessel)
    speed = body.speed_kn or vessel.service_speed_kn
    dep = body.departure_time if body.departure_time.tzinfo else body.departure_time.replace(tzinfo=timezone.utc)
    routes = []
    if body.route_set_id:
        rs = db.get(RouteSetRow, body.route_set_id)
        if rs is None:
            raise ApiError(404, "NOT_FOUND", f"Route set '{body.route_set_id}' not found.")
        for c in rs.result.get("candidates", []):
            if body.candidate_ids is None or c["id"] in body.candidate_ids:
                routes.append((c["id"], c["label"], c["coordinates"]))
    elif body.coordinates and len(body.coordinates) >= 2:
        routes.append(("custom", "Custom route", body.coordinates))
    if not routes:
        raise ApiError(422, "VALIDATION_ERROR", "Provide route_set_id (with candidates) or >= 2 coordinates.")

    results = []
    for rid, label, coords in routes:
        pts = [tuple(p) for p in coords]
        dist = route_total_distance_km(pts)
        cond = None
        if body.include_conditions:
            cond = env.route_conditions(pts, dep, speed, ["current_speed", "current_direction", "wave_height"])
        dur, arr = estimate_eta(dist, speed, dep, cond)
        fuel, co2 = estimate_fuel(dur.value, speed, vessel.ref_speed_kn, vessel.ref_consumption_tpd, vessel.fuel_type)
        results.append({"candidate_id": rid, "label": label, "distance_km": round(dist, 2),
                        "duration": dur.to_dict(), "eta": arr.to_dict(), "fuel": fuel.to_dict(), "co2": co2.to_dict(),
                        "conditions_summary": cond["summary"] if cond else None,
                        "conditions_provider": cond["provider"] if cond else None})
    return {"vessel": _out(vessel), "speed_kn": speed, "departure_time": dep.isoformat(), "evaluations": results,
            "notice": "Estimates are decision-support baselines with stated assumptions, not guarantees."}
