"""VoyageIQ API v1 (Phase 1): ports, route candidates, validation, rerouting, exclusion zones, readiness."""
import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import List, Optional

import numpy as np
from pyproj import Geod
from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.api.v1.schemas import (
    CandidateSetResponse, CandidatesRequest, ErrorResponse, PortListResponse, PortOut, ReadinessResponse,
    RerouteRequest, ValidateRequest, ValidationResponse, ZoneCreate, ZoneDefinition, ZoneEventOut, ZoneOut,
    ZoneUpdate,
)
from app.core.config import settings
from app.core.security import _limited, fair_compute, require_write_access, route_limiter
from app.core.status import engine_status
from app.db.base import get_session
from app.db.models import RouteSetRow
from app.routing.engine import RouteEngine, route_engine
from app.services.zone_service import ZoneService, build_geometry, zone_out

logger = logging.getLogger("voyageiq.api.v1")
PORTS_FILE = Path(__file__).resolve().parent.parent.parent / "data" / "ports.json"

ERR = {r: {"model": ErrorResponse} for r in (400, 404, 422, 429, 503)}
router = APIRouter(prefix="/api/v1", responses=ERR)


# ------------------------------------------------------------- dependencies
def get_engine() -> RouteEngine:
    return route_engine


def actor_of(request: Request) -> str:
    # Identity arrives in Phase 6 (P6-AUTH); until then the optional header is recorded as an *unverified* label.
    a = request.headers.get("X-Actor", "").strip()[:100]
    return f"unverified:{a}" if a else "anonymous"


def request_id_of(request: Request) -> Optional[str]:
    return getattr(request.state, "request_id", None)


class RateLimiter:
    """Dependency: per-client sliding-window limit for the expensive routing endpoints (ADR-13)."""

    def __init__(self, limiter=route_limiter):
        self.limiter = limiter

    @property
    def _hits(self):          # kept for tests that reset the window
        return self.limiter._hits

    async def __call__(self, request: Request):
        _limited(self.limiter, request, "Route computation is limited to {limit} requests per minute.")
        # Fair share of the serialised engine (PRI-001): held for the whole request, released after it.
        async with fair_compute(request):
            yield


rate_limit = RateLimiter()

MAX_VALIDATE_KM = 200_000          # five times round the Earth: far beyond any real voyage
_GEOD = Geod(ellps="WGS84")


def ensure_ready(engine: RouteEngine):
    if not (engine.spatial.is_ready and engine.graph.is_loaded):
        if engine_status.state == "failed":
            raise ApiError(503, "ENGINE_UNAVAILABLE",
                           "The routing engine could not load its geographic data. The operators have been "
                           "notified through the server logs; please try again later.",
                           {"reason_code": engine_status.reason_code})
        raise ApiError(503, "ENGINE_NOT_READY",
                       "The routing engine is still loading water polygons or the ocean graph. Retry shortly.",
                       {"retry_after_s": 10})


# --------------------------------------------------------------------- health
@router.get("/health", response_model=ReadinessResponse, tags=["system"])
def readiness(response: Response, engine: RouteEngine = Depends(get_engine), db: Session = Depends(get_session)):
    checks = {"water_index": engine.spatial.is_ready, "ocean_graph": engine.graph.is_loaded}
    try:
        db.execute(text("SELECT 1"))
        checks["database"] = True
    except Exception:
        checks["database"] = False
    if engine.graph.is_loaded:
        checks["graph_nodes"] = engine.graph.graph.number_of_nodes()
        checks["graph_edges"] = engine.graph.graph.number_of_edges()
    ready = checks["water_index"] and checks["ocean_graph"] and checks["database"]
    checks["engine_state"] = engine_status.state
    if engine_status.reason_code:
        checks["engine_reason_code"] = engine_status.reason_code
    checks["route_queue_waiting"] = engine.gate.waiting
    checks["route_computing"] = engine.gate.busy
    if not ready:
        response.status_code = 503
        response.headers["Retry-After"] = "10"
    return {"status": "ready" if ready else "not_ready", "checks": checks, "versions": engine.versions()}


@router.get("/live", tags=["system"])
async def liveness():
    """Liveness: the process is up and its event loop responds. Never touches the engine or the database,
    so a busy or still-loading engine does not get the container restarted."""
    return {"status": "alive", "uptime_s": round(engine_status.uptime_s, 1)}


# ---------------------------------------------------------------------- ports
SIZE_RANK = {"Large": 0, "Medium": 1, "Small": 2, "Very Small": 3}
PORT_INDEX_FIELDS = ("id", "name", "country", "lon", "lat", "category", "harbor_size", "region")


@lru_cache(maxsize=1)
def _catalogue():
    cat = json.loads(PORTS_FILE.read_text())
    by_id = {}
    for p in cat["ports"]:
        by_id[p["id"]] = p
        p["_search"] = " | ".join(str(x).lower() for x in (
            p["name"], p["country"], p.get("unlocode") or "", (p.get("unlocode") or "").replace(" ", ""),
            p.get("alternate_name") or "", *(p.get("also_known_as") or []), p["id"], *(p.get("aliases") or [])))
    for p in cat["ports"]:
        for a in p.get("aliases") or []:
            by_id.setdefault(a, p)
    cat["_by_id"] = by_id
    return cat


def _public(p: dict) -> dict:
    return {k: v for k, v in p.items() if not k.startswith("_")}


def _rank(p: dict, ql: str):
    name = p["name"].lower()
    names = [name] + [n.lower() for n in p.get("also_known_as") or []]
    if any(n == ql for n in names) or ql in (p.get("aliases") or []) or ql == p["id"]:
        tier = 0
    elif any(n.startswith(ql) for n in names):
        tier = 1
    elif any(f" {ql}" in f" {n}" for n in names):
        tier = 2
    else:
        tier = 3
    return tier, SIZE_RANK.get(p.get("harbor_size") or "", 4), name


@router.get("/ports", response_model=PortListResponse, tags=["ports"])
def list_ports(q: Optional[str] = Query(default=None, max_length=100), limit: int = Query(default=50, ge=1, le=500),
               category: Optional[str] = Query(default=None, max_length=40),
               region: Optional[str] = Query(default=None, max_length=60),
               country: Optional[str] = Query(default=None, max_length=60)):
    """Search the port catalogue by name, alternative names, country, UN/LOCODE or id; filter by category, ocean
    region and country. Results are ranked: exact name, name prefix, word match, then larger harbours first."""
    cat = _catalogue()
    ports = cat["ports"]
    if category:
        ports = [p for p in ports if p.get("category") == category]
    if region:
        rl = region.lower()
        ports = [p for p in ports if p["region"].lower() == rl]
    if country:
        cl = country.lower()
        ports = [p for p in ports if p["country"].lower() == cl or (p.get("country_code") or "").lower() == cl]
    if q and q.strip():
        ql = q.strip().lower()
        ports = sorted((p for p in ports if ql in p["_search"]), key=lambda p: _rank(p, ql))
    return {**{k: cat[k] for k in ("catalogue_version", "provenance")}, "total": len(ports),
            "ports": [_public(p) for p in ports[:limit]]}


@router.get("/ports/index", tags=["ports"])
def port_index(response: Response):
    """Every catalogue port in a compact form for map display: `fields` names the columns of each `rows` entry."""
    cat = _catalogue()
    response.headers["Cache-Control"] = "public, max-age=3600"
    return {"catalogue_version": cat["catalogue_version"], "fields": list(PORT_INDEX_FIELDS),
            "rows": [[p.get(f) for f in PORT_INDEX_FIELDS] for p in cat["ports"]]}


@router.get("/ports/{port_id}", response_model=PortOut, tags=["ports"])
def get_port(port_id: str):
    p = _catalogue()["_by_id"].get(port_id)
    if p is None:
        raise ApiError(404, "NOT_FOUND", f"Port '{port_id}' not found in the catalogue.")
    return _public(p)


# --------------------------------------------------------------------- routes
def _persist(db: Session, kind: str, body, result: dict, constraints, request_id) -> str:
    req = body.model_dump(mode="json")
    row = RouteSetRow(kind=kind, status=result["status"], request=req, request_hash=RouteEngine.request_hash(req),
                      constraint_fingerprint=constraints.fingerprint() if constraints else None,
                      applied_zone_ids=[z.id for z in constraints.zones] if constraints else [],
                      versions=result["versions"], result=result, request_id=request_id)
    db.add(row)
    db.commit()
    return row.id


@router.post("/routes/candidates", response_model=CandidateSetResponse, tags=["routes"],
             dependencies=[Depends(rate_limit)])
def route_candidates(body: CandidatesRequest, request: Request, engine: RouteEngine = Depends(get_engine),
                     db: Session = Depends(get_session)):
    """Generate up to three validated, operationally distinct candidate routes.

    Every returned candidate has passed segment-level validation against water geometry and the effective
    exclusion zones. When no route is feasible, `status` is `no_feasible_route` with a `reason_code`.
    """
    ensure_ready(engine)
    constraints = ZoneService(db).constraint_set(body.constraints)
    result = engine.generate_candidates(body.origin.t(), body.destination.t(),
                                        waypoints=[w.t() for w in body.waypoints], constraints=constraints,
                                        refinement_level=body.refinement_level,
                                        max_alternatives=body.max_alternatives)
    result = json.loads(json.dumps(result, default=str))
    if body.persist:
        result["route_set_id"] = _persist(db, "candidates", body, result, constraints, request_id_of(request))
    return result


@router.get("/routes/sets/{route_set_id}", response_model=CandidateSetResponse, tags=["routes"])
def get_route_set(route_set_id: str, db: Session = Depends(get_session)):
    row = db.get(RouteSetRow, route_set_id)
    if row is None:
        raise ApiError(404, "NOT_FOUND", f"Route set '{route_set_id}' not found.")
    return {**row.result, "route_set_id": row.id}


@router.post("/routes/validate", response_model=ValidationResponse, tags=["routes"],
             dependencies=[Depends(rate_limit)])
def validate_route(body: ValidateRequest, engine: RouteEngine = Depends(get_engine), db: Session = Depends(get_session)):
    """Validate an arbitrary route geometry segment by segment (water coverage + exclusion zones)."""
    ensure_ready(engine)
    for lon, lat in body.coordinates:
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ApiError(422, "INVALID_GEOMETRY", "Coordinates must be [lon, lat] within WGS84 ranges.")
    # Validation cost grows with total length (segments are densified every ~20 km), not just point count.
    arr = np.asarray(body.coordinates, dtype=float)
    _, _, d = _GEOD.inv(arr[:-1, 0], arr[:-1, 1], arr[1:, 0], arr[1:, 1])
    total_km = float(np.sum(d)) / 1000.0
    if total_km > MAX_VALIDATE_KM:
        raise ApiError(422, "INVALID_GEOMETRY", f"Route is {total_km:,.0f} km long; at most {MAX_VALIDATE_KM:,.0f} km "
                       "can be validated per request.", {"total_km": round(total_km), "max_km": MAX_VALIDATE_KM})
    constraints = ZoneService(db).constraint_set(body.constraints)
    report = engine.validate([tuple(c) for c in body.coordinates], constraints)
    report = json.loads(json.dumps(report, default=str))
    report["constraints"] = constraints.summary()
    return report


@router.post("/routes/reroute", response_model=CandidateSetResponse, tags=["routes"],
             dependencies=[Depends(rate_limit)])
def reroute(body: RerouteRequest, request: Request, engine: RouteEngine = Depends(get_engine),
            db: Session = Depends(get_session)):
    """Recompute from the vessel's current position under the current constraints and compare with the
    previous route (given inline, or by `previous_route_set_id` + `previous_candidate_id`)."""
    ensure_ready(engine)
    previous = body.previous_route
    if previous is None and body.previous_route_set_id:
        row = db.get(RouteSetRow, body.previous_route_set_id)
        if row is None:
            raise ApiError(404, "NOT_FOUND", f"Route set '{body.previous_route_set_id}' not found.")
        cands = row.result.get("candidates", [])
        match = [c for c in cands if c["id"] == body.previous_candidate_id] if body.previous_candidate_id else cands[:1]
        if not match:
            raise ApiError(404, "NOT_FOUND", "Previous candidate not found in that route set.")
        previous = match[0]["coordinates"]
    constraints = ZoneService(db).constraint_set(body.constraints)
    result = engine.reroute(body.current_position.t(), body.destination.t(),
                            waypoints=[w.t() for w in body.waypoints], constraints=constraints,
                            previous_route=[tuple(p) for p in previous] if previous else None,
                            refinement_level=body.refinement_level, max_alternatives=body.max_alternatives,
                            speed_kn=body.speed_kn)
    result = json.loads(json.dumps(result, default=str))
    if body.persist:
        result["route_set_id"] = _persist(db, "reroute", body, result, constraints, request_id_of(request))
    return result


# ---------------------------------------------------------------------- zones
@router.get("/constraints/exclusion-zones", response_model=List[ZoneOut], tags=["constraints"])
def list_zones(include_inactive: bool = True, db: Session = Depends(get_session)):
    return [zone_out(r) for r in ZoneService(db).list(include_inactive=include_inactive)]


@router.post("/constraints/exclusion-zones", response_model=ZoneOut, status_code=201, tags=["constraints"],
             dependencies=[Depends(require_write_access)])
def create_zone(body: ZoneCreate, request: Request, db: Session = Depends(get_session)):
    """Create an exclusion zone. Zones are hard constraints for all subsequent route requests while
    active and inside their validity window. User-drawn zones are not official navigational warnings."""
    return zone_out(ZoneService(db).create(body, actor_of(request), request_id_of(request)))


@router.post("/constraints/exclusion-zones/preview", tags=["constraints"])
def preview_zone(body: ZoneDefinition):
    """Validate a zone definition and return its effective (buffered) GeoJSON geometry without saving it.

    Public deployments use this for zones a visitor keeps in their own browser and sends with each request as
    `constraints.inline_zones`; nothing is stored and no other user is affected."""
    spec, geom = build_geometry(body)
    return {"spec": spec, "geometry": geom}


@router.get("/constraints/exclusion-zones/{zone_id}", response_model=ZoneOut, tags=["constraints"])
def get_zone(zone_id: str, db: Session = Depends(get_session)):
    return zone_out(ZoneService(db).get(zone_id))


@router.patch("/constraints/exclusion-zones/{zone_id}", response_model=ZoneOut, tags=["constraints"],
             dependencies=[Depends(require_write_access)])
def update_zone(zone_id: str, body: ZoneUpdate, request: Request, db: Session = Depends(get_session)):
    return zone_out(ZoneService(db).update(zone_id, body, actor_of(request), request_id_of(request)))


@router.delete("/constraints/exclusion-zones/{zone_id}", status_code=204, tags=["constraints"],
             dependencies=[Depends(require_write_access)])
def delete_zone(zone_id: str, request: Request, db: Session = Depends(get_session)):
    ZoneService(db).delete(zone_id, actor_of(request), request_id_of(request))
    return Response(status_code=204)


@router.get("/constraints/exclusion-zones/{zone_id}/events", response_model=List[ZoneEventOut], tags=["constraints"])
def zone_events(zone_id: str, db: Session = Depends(get_session)):
    return [{"id": e.id, "zone_id": e.zone_id, "event_type": e.event_type, "actor": e.actor,
             "request_id": e.request_id, "at": e.at, "before": e.before, "after": e.after}
            for e in ZoneService(db).events(zone_id)]


# ----------------------------------------------------------------------- meta
@router.get("/meta", tags=["system"])
def meta():
    """Request limits and the passage registry, so clients don't hardcode them."""
    from app.routing.chokepoints import CHOKEPOINTS
    return {
        "limits": {"max_waypoints": settings.max_waypoints, "max_validate_points": settings.max_validate_points,
                   "max_validate_km": MAX_VALIDATE_KM,
                   "max_alternatives": 3, "refinement_levels": [1, 2, 3],
                   "route_rate_limit_per_minute": settings.route_rate_limit_per_minute,
                   "max_inline_zones": 50, "route_compute_budget_s": settings.route_compute_budget_s},
        "write_access": settings.write_access,
        "passages": [{"id": k, "name": v.get("name", k), "supported": bool(v.get("supported", True)),
                      "bbox": v.get("bbox"), "note": v.get("note") or v.get("limitation")}
                     for k, v in CHOKEPOINTS.items()],
    }
