"""Builds, ranks and stores plans."""
import time
from datetime import timedelta

from fastapi import APIRouter, Request
from sqlalchemy import delete, select

from . import decision
from .auth import CurrentUser, client_ip
from .common import Body, Priorities, invalid_state, iso, new_id, not_found, now, parse, source
from .db import Plan, Vessel
from .voyages import EDITABLE, owned_voyage, require

router = APIRouter(prefix="/voyages")
PLANS_KEPT = 20         # per voyage, besides the selected one; a plan is about 120 kB
LIMITATIONS = [
    "The vessel's draft, beam and height are not checked against canal, strait or water depth limits.",
    "Decision support only. The master decides and remains responsible for the route.",
    "Arrival times assume a constant speed, without canal waiting time, port stays or weather routing.",
    "Security levels are this platform's own planning scale on approximate areas, not official advisories."]


class Rescore(Body):
    priorities: Priorities


def build(voyage_id: str, inputs: dict, priorities: dict, found: dict, evaluation: dict) -> dict:
    at = now()
    candidates = []
    for c, r in zip(found["candidates"], evaluation["routes"]):
        candidates.append({
            "id": r["id"], "label": c["label"], "rank": 0, "recommended": False, "feasible": True, "violations": [],
            "coordinates": r["coordinates"], "distanceNm": r["distanceNm"], "durationHours": r["durationHours"],
            "eta": r["eta"], "passages": [{"id": p["id"], "name": p["name"]} for p in c.get("traversed_passages") or []],
            "fuel": r["fuel"], "cost": cost(r["fuel"], r["durationHours"], inputs), "risk": r["risk"],
            "weather": r["weather"], "security": r["security"], "score": None, "explanation": r["explanation"],
            "segments": r["segments"], "warnings": _unique(c.get("warnings"), r["warnings"])})
    warnings = _unique(found.get("warnings"), evaluation["warnings"])
    if found.get("fewer_alternatives_reason"):
        n = len(candidates)
        warnings.append("Only one route was found." if n == 1 else f"Only {n} clearly different routes were found.")
    if parse(inputs["departureTime"]) < at - timedelta(hours=1):
        warnings.append("The departure time is in the past. Arrival times are calculated from it.")
    routing = source("ROUTING", "VoyageIQ route engine", "LIVE", at, None,
                     "Coastline data © OpenStreetMap contributors (ODbL)",
                     "Routes are checked against coastline polygons, not against nautical charts.")
    draft = {"voyageId": voyage_id, "candidates": candidates, "sources": [routing, *evaluation["sources"]],
             "degraded": evaluation["degraded"], "warnings": warnings,
             "limitations": _unique(found.get("data_limitations"), LIMITATIONS),
             "engineVersions": found.get("versions") or {}, "models": evaluation["models"]}
    return rank(draft, inputs, priorities)


def rank(plan: dict, inputs: dict, priorities: dict) -> dict:
    """A new plan with the stored candidates ranked for these priorities; predictions are untouched."""
    models = plan["models"]
    validated = bool(models) and all(models[k]["validated"] for k in ("risk", "fuel"))
    ranked, recommendation = decision.decide([_option(c) for c in plan["candidates"]], priorities,
                                             inputs["vessel"]["maxWaveHeightM"], validated)
    by_id = {c["id"]: c for c in plan["candidates"]}
    return {**plan, "id": new_id(), "createdAt": iso(now()), "priorities": priorities, "recommendation": recommendation,
            "candidates": [{
                **by_id[r.option.id], "rank": r.rank, "recommended": r.option.id == recommendation["candidateId"],
                "feasible": r.feasible, "violations": r.violations, "score": r.score,
                # The decision sentences come first; on a re-rank they replace the identical earlier ones.
                "explanation": _unique(r.explanation, by_id[r.option.id]["explanation"])} for r in ranked]}


def cost(fuel: dict | None, hours: float, inputs: dict) -> dict | None:
    price, daily = inputs["fuelPriceUsdPerT"], inputs["vessel"]["dailyOperatingCostUsd"]
    fuel_usd = None if fuel is None or price is None else float(round(fuel["valueT"] * price))
    operating = None if daily is None else float(round(daily * hours / 24))
    if fuel_usd is None and operating is None:
        return None
    return {"fuelUsd": fuel_usd, "operatingUsd": operating,
            "totalUsd": None if fuel_usd is None or operating is None else fuel_usd + operating}


def _option(c: dict) -> decision.Option:
    money, risk = c["cost"] or {}, c["risk"] or {}
    usd = basis = None
    if money:
        usd = (money["fuelUsd"] or 0) + (money["operatingUsd"] or 0)
        basis = ("fuel and operating cost" if money["totalUsd"] is not None
                 else "fuel only" if money["fuelUsd"] is not None else "operating cost only")
    return decision.Option(
        c["id"], c["label"], c["distanceNm"], c["durationHours"], c["fuel"] and c["fuel"]["valueT"], usd, basis,
        risk.get("score"), risk.get("low"), risk.get("high"), risk.get("classification"), c["weather"]["maxWaveHeightM"],
        c["weather"]["coverage"], c["weather"].get("waveCoverage", c["weather"]["coverage"]), c["security"]["maxLevel"],
        tuple(f"{a['name']} (security level {a['level']})" for a in c["security"]["areas"] if a["level"] >= 3))


def _unique(*lists) -> list[str]:
    return list(dict.fromkeys(x for items in lists for x in items or []))


def stored_plan(s, voyage_id: str, plan_id: str) -> Plan:
    p = s.scalar(select(Plan).where(Plan.id == plan_id, Plan.voyage_id == voyage_id))
    if p is None:
        raise not_found("Plan")
    return p


def _save(s, v, plan: dict, inputs: dict, version: int, status: str):
    s.add(Plan(id=plan["id"], voyage_id=v.id, input_version=version, inputs=inputs, document=plan))
    s.flush()
    v.latest_plan_id, v.status, v.updated_at = plan["id"], status, now()
    keep = select(Plan.id).where(Plan.voyage_id == v.id).order_by(Plan.created_at.desc(), Plan.id).limit(PLANS_KEPT)
    old = [i for i in s.scalars(select(Plan.id).where(Plan.voyage_id == v.id, Plan.id.not_in(keep.scalar_subquery())))
           if i not in (v.selected_plan_id, v.latest_plan_id)]
    s.execute(delete(Plan).where(Plan.id.in_(old)))


@router.post("/{voyage_id}/plan")
def make_plan(voyage_id: str, user: CurrentUser, request: Request):
    app, started = request.app.state, time.monotonic()
    with app.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id)
        require(v, "PLANNED")
        vessel, trip, version = s.get(Vessel, v.vessel_id).spec, v.input, v.input_version
    inputs = {"vessel": vessel, "origin": trip["origin"], "destination": trip["destination"],
              "departureTime": trip["departureTime"], "speedKn": trip["speedKn"] or vessel["serviceSpeedKn"],
              "loadFactor": trip["loadFactor"], "fuelPriceUsdPerT": trip["fuelPriceUsdPerT"]}
    with app.guard.slot(user.id):       # external calls stay outside database transactions
        ip = client_ip(request)
        found = app.evaluator.engine.candidates(*([trip[k]["lon"], trip[k]["lat"]] for k in ("origin", "destination")), ip)
        evaluation = app.evaluator.evaluate([(c["id"], c["coordinates"]) for c in found["candidates"]], vessel,
                                            inputs["loadFactor"], inputs["speedKn"], parse(inputs["departureTime"]), ip,
                                            started)
        plan = build(voyage_id, inputs, trip["priorities"] or user.priorities, found, evaluation)
    with app.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        require(v, "PLANNED")
        if v.input_version != version:
            raise invalid_state("The voyage changed while it was being planned. Plan again.")
        v.clear_selection()
        _save(s, v, plan, inputs, version, "PLANNED")
    return plan


@router.get("/{voyage_id}/plans/{plan_id}")
def get_plan(voyage_id: str, plan_id: str, user: CurrentUser, request: Request):
    with request.app.state.db.tx() as s:
        return stored_plan(s, owned_voyage(s, user.id, voyage_id).id, plan_id).document


@router.post("/{voyage_id}/rescore")
def rescore(voyage_id: str, body: Rescore, user: CurrentUser, request: Request):
    request.app.state.rescores.check(user.id, "Too many requests. Try again shortly.")
    with request.app.state.db.tx() as s:
        v = owned_voyage(s, user.id, voyage_id, lock=True)
        if v.status not in EDITABLE or v.latest_plan_id is None:
            raise invalid_state("There is no current plan to re-rank.")
        old = stored_plan(s, v.id, v.latest_plan_id)
        plan = rank(old.document, old.inputs, body.priorities.model_dump())
        # An earlier selection stays valid: it refers to its own plan, whose routes are the same.
        _save(s, v, plan, old.inputs, old.input_version, v.status)
        return plan
