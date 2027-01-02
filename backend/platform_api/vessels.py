"""Vessels, owned by the signed-in user."""
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field, field_validator
from sqlalchemy import select

from .auth import CurrentUser
from .common import ApiError, Body, iso, not_found, now
from .db import Vessel, Voyage

router = APIRouter(prefix="/vessels")


class VesselInput(Body):
    name: str = Field(min_length=1, max_length=100)
    vessel_type: Literal["container", "bulk_carrier", "tanker", "lng_carrier", "general_cargo", "ro_ro", "passenger",
                         "other"]
    imo_number: str | None = None
    dwt_t: float | None = Field(None, ge=1, le=700_000)
    length_m: float | None = Field(None, ge=5, le=500)
    beam_m: float | None = Field(None, ge=1, le=100)
    design_draft_m: float | None = Field(None, ge=0.5, le=35)
    service_speed_kn: float = Field(ge=1, le=40)
    ref_speed_kn: float | None = Field(None, ge=1, le=40)
    ref_consumption_tpd: float | None = Field(None, ge=0.1, le=500)
    fuel_type: Literal["HFO", "LFO", "VLSFO", "MDO", "MGO", "LNG"]
    max_wave_height_m: float | None = Field(None, ge=0.5, le=20)
    daily_operating_cost_usd: float | None = Field(None, ge=0, le=10_000_000)

    @field_validator("imo_number")
    @classmethod
    def _imo(cls, v):
        if not v:
            return None
        if len(v) != 7 or not (v.isascii() and v.isdigit()) or \
                sum((7 - i) * int(v[i]) for i in range(6)) % 10 != int(v[6]):
            raise ValueError("must be 7 digits with a valid check digit")
        return v


def same_for_planning(a: dict, b: dict) -> bool:
    """True when a plan made for one is valid for the other (identity fields do not matter)."""
    def strip(v):
        return {k: x for k, x in v.items() if k not in ("name", "imoNumber")}
    return strip(a) == strip(b)


def vessel_json(v: Vessel) -> dict:
    return {**v.spec, "id": v.id, "createdAt": iso(v.created_at), "updatedAt": iso(v.updated_at)}


def owned_vessel(s, owner: str, vessel_id: str, lock: bool = False) -> Vessel:
    q = select(Vessel).where(Vessel.id == vessel_id, Vessel.owner_id == owner)
    v = s.scalar(q.with_for_update() if lock else q)
    if v is None:
        raise not_found("Vessel")
    return v


@router.get("")
def list_vessels(user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        rows = s.scalars(select(Vessel).where(Vessel.owner_id == user.id).order_by(Vessel.created_at, Vessel.id))
        return [vessel_json(v) for v in rows]


@router.post("", status_code=201)
def create_vessel(body: VesselInput, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = Vessel(owner_id=user.id, spec=body.model_dump(by_alias=True))
        s.add(v)
        s.flush()
        return vessel_json(v)


@router.get("/{vessel_id}")
def get_vessel(vessel_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        return vessel_json(owned_vessel(s, user.id, vessel_id))


@router.put("/{vessel_id}")
def put_vessel(vessel_id: str, body: VesselInput, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = owned_vessel(s, user.id, vessel_id)
        v.spec, v.updated_at = body.model_dump(by_alias=True), now()
        return vessel_json(v)


@router.delete("/{vessel_id}", status_code=204)
def delete_vessel(vessel_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = owned_vessel(s, user.id, vessel_id, lock=True)      # no voyage can start using it meanwhile
        if s.scalar(select(Voyage.id).where(Voyage.vessel_id == v.id).limit(1)):
            raise ApiError(409, "CONFLICT", "This vessel is used by a voyage and cannot be deleted.")
        s.delete(v)
