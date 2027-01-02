"""Voyages and their life cycle: DRAFT → PLANNED → ROUTE_SELECTED → ACTIVE → COMPLETED, or CANCELLED."""
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Body as JsonBody, Query, Request
from fastapi.exceptions import RequestValidationError
from pydantic import Field, ValidationError
from sqlalchemy import func, select, update

from .auth import CurrentUser
from .common import ApiError, Body, Priorities, UtcTime, invalid, invalid_state, iso, not_found, now, parse
from .db import Alert, Plan, Vessel, Voyage
from .geometry import distance_nm
from .vessels import owned_vessel, same_for_planning

router = APIRouter(prefix="/voyages")
NEXT = {"DRAFT": {"PLANNED", "CANCELLED"},
        "PLANNED": {"DRAFT", "PLANNED", "ROUTE_SELECTED", "CANCELLED"},
        "ROUTE_SELECTED": {"DRAFT", "PLANNED", "ROUTE_SELECTED", "ACTIVE", "CANCELLED"},
        "ACTIVE": {"COMPLETED", "CANCELLED"}, "COMPLETED": set(), "CANCELLED": set()}
EDITABLE = {"DRAFT", "PLANNED", "ROUTE_SELECTED"}       # inputs, plans and the selection can change only before departure
Status = Literal["DRAFT", "PLANNED", "ROUTE_SELECTED", "ACTIVE", "COMPLETED", "CANCELLED"]


class Place(Body):
    name: str = Field(min_length=1, max_length=120)
    lon: float = Field(ge=-180, le=180)
    lat: float = Field(ge=-90, le=90)


class VoyageInput(Body):
    name: str = Field(min_length=1, max_length=120)
    vessel_id: str = Field(min_length=1, max_length=36)
    origin: Place
    destination: Place
    departure_time: UtcTime
    speed_kn: float | None = Field(None, ge=1, le=40)
    load_factor: float | None = Field(None, ge=0, le=1)
    fuel_price_usd_per_t: float | None = Field(None, ge=1, le=10_000)
    priorities: Priorities | None = None

    def stored(self) -> dict:
        return {**self.model_dump(by_alias=True, exclude={"departure_time"}), "departureTime": iso(self.departure_time)}


class Select(Body):
    plan_id: str = Field(min_length=1, max_length=36)
    candidate_id: str = Field(min_length=1, max_length=100)
    acknowledge_limitations: bool = False
    override_reason: str | None = Field(None, max_length=1000)


class Complete(Body):
    actual_fuel_t: float | None = Field(None, ge=0, le=100_000)
    actual_arrival: UtcTime | None = None


def owned_voyage(s, owner: str, voyage_id: str, lock: bool = False) -> Voyage:
    q = select(Voyage).where(Voyage.id == voyage_id, Voyage.owner_id == owner)
    v = s.scalar(q.with_for_update() if lock else q)
    if v is None:
        raise not_found("Voyage")
    return v


def require(v: Voyage, target: str):
    if target not in NEXT[v.status]:
        raise invalid_state(f"This is not possible while the voyage is {v.status}.", status=v.status)


def open_alerts(s, ids: list[str]) -> dict[str, int]:
    return dict(s.execute(select(Alert.voyage_id, func.count()).where(
        Alert.voyage_id.in_(ids), Alert.acknowledged_at.is_(None), Alert.resolved_at.is_(None))
        .group_by(Alert.voyage_id)).all())


def summaries(s, rows: list[Voyage]) -> list[dict]:
    names = {v.id: v.spec["name"] for v in s.scalars(select(Vessel).where(Vessel.id.in_({r.vessel_id for r in rows})))}
    alerts = open_alerts(s, [r.id for r in rows])
    out = []
    for v in rows:
        sel = v.selected_summary or {}
        out.append({"id": v.id, "name": v.input["name"], "vesselId": v.vessel_id, "vesselName": names.get(v.vessel_id),
                    "origin": v.input["origin"], "destination": v.input["destination"],
                    "departureTime": v.input["departureTime"], "status": v.status,
                    "selectedCandidateLabel": sel.get("label"), "distanceNm": sel.get("distanceNm"),
                    "riskScore": sel.get("riskScore"), "fuelT": sel.get("fuelT"), "openAlerts": alerts.get(v.id, 0),
                    "updatedAt": iso(v.updated_at)})
    return out


def voyage_json(s, v: Voyage) -> dict:
    plan = s.get(Plan, v.latest_plan_id) if v.latest_plan_id else None
    return {**summaries(s, [v])[0], **{k: v.input[k] for k in ("speedKn", "loadFactor", "fuelPriceUsdPerT", "priorities")},
            "latestPlan": plan and plan.document,
            "selection": None if v.selected_candidate_id is None else {
                "planId": v.selected_plan_id, "candidateId": v.selected_candidate_id, "selectedAt": iso(v.selected_at),
                "overrideReason": v.override_reason}}


def page_of(s, owner: str, status: str | None, page: int, size: int) -> tuple[list[dict], int]:
    where = [Voyage.owner_id == owner] + ([Voyage.status == status] if status else [])
    rows = s.scalars(select(Voyage).where(*where).order_by(Voyage.updated_at.desc(), Voyage.id)
                     .limit(size).offset(page * size)).all()
    return summaries(s, rows), s.scalar(select(func.count()).select_from(Voyage).where(*where))


def _check(s, owner: str, body: VoyageInput, check_departure: bool):
    try:
        owned_vessel(s, owner, body.vessel_id, lock=True)
    except ApiError:
        raise invalid("vesselId", "is not one of your vessels") from None
    if check_departure and not now() - timedelta(days=1) <= body.departure_time <= now() + timedelta(days=730):
        raise invalid("departureTime", "must be between one day ago and two years from now")
    if distance_nm(*([p.lon, p.lat] for p in (body.origin, body.destination))) < 1:
        raise invalid("destination", "must be at least 1 nm from the origin")


@router.get("")
def list_voyages(user: CurrentUser, request: Request, status: Status | None = None,
                 page: int = Query(0, ge=0, le=100_000), size: int = Query(20, ge=1, le=100)):
    with request.app.state.db.tx() as s:
        items, total = page_of(s, user.id, status, page, size)
    return {"items": items, "page": page, "size": size, "total": total}


@router.post("", status_code=201)
def create_voyage(body: VoyageInput, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        _check(s, user.id, body, True)
        v = Voyage(owner_id=user.id, vessel_id=body.vessel_id, input=body.stored())
        s.add(v)
        s.flush()
        return voyage_json(s, v)


@router.get("/{voyage_id}")
def get_voyage(voyage_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        return voyage_json(s, owned_voyage(s, user.id, voyage_id))


@router.patch("/{voyage_id}")
def patch_voyage(voyage_id: str, user: CurrentUser, request: Request, changes: dict[str, Any] = JsonBody()):
    """Applies only the fields present; an explicit null clears an optional value."""
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        if v.status not in EDITABLE:
            raise invalid_state(f"A voyage that is {v.status} can no longer be edited.", status=v.status)
        try:
            body = VoyageInput.model_validate({**v.input, **changes})
        except ValidationError as e:
            raise RequestValidationError(e.errors()) from None
        new = body.stored()
        if {**new, "name": None} != {**v.input, "name": None}:      # a new name alone keeps the plan
            _check(s, user.id, body, body.departure_time != parse(v.input["departureTime"]))
            v.clear_selection()
            v.vessel_id, v.latest_plan_id, v.status = body.vessel_id, None, "DRAFT"
            v.input_version += 1
        v.input, v.updated_at = new, now()
        s.flush()
        return voyage_json(s, v)


@router.delete("/{voyage_id}", status_code=204)
def delete_voyage(voyage_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        if v.status == "ACTIVE":
            raise invalid_state("An active voyage cannot be deleted. Complete or cancel it first.", status=v.status)
        s.delete(v)


def _current(s, v: Voyage, plan: Plan):
    """Refuses a plan whose voyage or vessel data changed after it was made: its limits were checked on old values."""
    if plan.input_version != v.input_version or \
            not same_for_planning(s.get(Vessel, v.vessel_id).spec, plan.inputs["vessel"]):
        raise invalid_state("The voyage or vessel changed after this plan was made. Plan again.")


@router.post("/{voyage_id}/select")
def select_route(voyage_id: str, body: Select, user: CurrentUser, request: Request):
    if not body.acknowledge_limitations:
        raise invalid("acknowledgeLimitations", "must be true: the limitations have to be acknowledged")
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        require(v, "ROUTE_SELECTED")
        plan = s.scalar(select(Plan).where(Plan.id == body.plan_id, Plan.voyage_id == v.id))
        if plan is None:
            raise not_found("Plan")
        _current(s, v, plan)
        c = next((c for c in plan.document["candidates"] if c["id"] == body.candidate_id), None)
        if c is None:
            raise not_found("Candidate")
        recommended = c["id"] == plan.document["recommendation"]["candidateId"]
        if not recommended and not body.override_reason:
            raise invalid("overrideReason", "is required when the choice is not the recommended route")
        v.selected_plan_id, v.selected_candidate_id, v.selected_at = plan.id, c["id"], now()
        v.override_reason = None if recommended else body.override_reason
        v.selected_summary = {"label": c["label"], "distanceNm": c["distanceNm"],
                              "riskScore": c["risk"] and c["risk"]["score"], "fuelT": c["fuel"] and c["fuel"]["valueT"]}
        v.status, v.updated_at = "ROUTE_SELECTED", now()
        s.flush()
        return voyage_json(s, v)


@router.post("/{voyage_id}/start")
def start_voyage(voyage_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        require(v, "ACTIVE")
        _current(s, v, s.get(Plan, v.selected_plan_id))
        if parse(v.input["departureTime"]) > now() + timedelta(days=2):
            raise invalid_state("The planned departure is more than two days away, so this plan's forecast would not match. "
                                "Change the departure time and plan again.")
        v.status, v.started_at, v.updated_at = "ACTIVE", now(), now()
        s.flush()
        return voyage_json(s, v)


def _close_alerts(s, v: Voyage):
    s.execute(update(Alert).where(Alert.voyage_id == v.id, Alert.resolved_at.is_(None)).values(resolved_at=now()))


@router.post("/{voyage_id}/complete")
def complete_voyage(voyage_id: str, user: CurrentUser, request: Request, body: Complete | None = None):
    body = body or Complete()
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        require(v, "COMPLETED")
        if body.actual_arrival and body.actual_arrival > now() + timedelta(minutes=5):
            raise invalid("actualArrival", "must not be in the future")
        v.status, v.completed_at, v.updated_at = "COMPLETED", now(), now()
        _close_alerts(s, v)
        v.actual_fuel_t, v.actual_arrival = body.actual_fuel_t, body.actual_arrival
        s.flush()
        return voyage_json(s, v)


@router.post("/{voyage_id}/cancel")
def cancel_voyage(voyage_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        require(v, "CANCELLED")
        v.status, v.updated_at = "CANCELLED", now()
        _close_alerts(s, v)
        s.flush()
        return voyage_json(s, v)
