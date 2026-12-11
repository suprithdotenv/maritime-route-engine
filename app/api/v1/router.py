"""VoyageIQ API v1 (Phase 1): ports, route candidates, validation, rerouting, exclusion zones, readiness."""
import json
import logging
import threading
import time
from collections import defaultdict, deque
from functools import lru_cache
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.api.v1.schemas import (
    CandidateSetResponse, CandidatesRequest, ErrorResponse, PortListResponse, PortOut, ReadinessResponse,
    RerouteRequest, ValidateRequest, ValidationResponse, ZoneCreate, ZoneEventOut, ZoneOut, ZoneUpdate,
)
from app.core.config import settings
from app.db.base import get_session
from app.db.models import RouteSetRow
from app.routing.engine import RouteEngine, route_engine
from app.services.zone_service import ZoneService, zone_out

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
    """Per-client sliding-window limit for the expensive routing endpoints (in-process; ADR-13)."""

    def __init__(self):
        self._hits = defaultdict(deque)
        self._lock = threading.Lock()

    def __call__(self, request: Request):
        limit = settings.route_rate_limit_per_minute
        if limit <= 0:
            return
        key = request.client.host if request.client else "unknown"
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > 60.0:
                q.popleft()
            if len(q) >= limit:
                raise ApiError(429, "RATE_LIMITED", f"Route computation is limited to {limit} requests per minute.",
                               {"retry_after_s": int(60 - (now - q[0])) + 1})
            q.append(now)


rate_limit = RateLimiter()


def ensure_ready(engine: RouteEngine):
    if not (engine.spatial.is_ready and engine.graph.is_loaded):
        raise ApiError(503, "ENGINE_NOT_READY",
                       "The routing engine is still loading water polygons or the ocean graph. Retry shortly.")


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
    if not ready:
        response.status_code = 503
    return {"status": "ready" if ready else "not_ready", "checks": checks, "versions": engine.versions()}


# ---------------------------------------------------------------------- ports
@lru_cache(maxsize=1)
def _catalogue():
    return json.loads(PORTS_FILE.read_text())


@router.get("/ports", response_model=PortListResponse, tags=["ports"])
def list_ports(q: Optional[str] = Query(default=None, max_length=100), limit: int = Query(default=50, ge=1, le=500)):
    cat = _catalogue()
    ports = cat["ports"]
    if q:
        ql = q.lower()
        ports = [p for p in ports if ql in p["name"].lower() or ql in p["country"].lower()
                 or ql in p["region"].lower() or ql in p["id"]]
    return {**{k: cat[k] for k in ("catalogue_version", "provenance")}, "ports": ports[:limit]}


@router.get("/ports/{port_id}", response_model=PortOut, tags=["ports"])
def get_port(port_id: str):
    for p in _catalogue()["ports"]:
        if p["id"] == port_id:
            return p
    raise ApiError(404, "NOT_FOUND", f"Port '{port_id}' not found in the catalogue.")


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


@router.post("/constraints/exclusion-zones", response_model=ZoneOut, status_code=201, tags=["constraints"])
def create_zone(body: ZoneCreate, request: Request, db: Session = Depends(get_session)):
    """Create an exclusion zone. Zones are hard constraints for all subsequent route requests while
    active and inside their validity window. User-drawn zones are not official navigational warnings."""
    return zone_out(ZoneService(db).create(body, actor_of(request), request_id_of(request)))


@router.get("/constraints/exclusion-zones/{zone_id}", response_model=ZoneOut, tags=["constraints"])
def get_zone(zone_id: str, db: Session = Depends(get_session)):
    return zone_out(ZoneService(db).get(zone_id))


@router.patch("/constraints/exclusion-zones/{zone_id}", response_model=ZoneOut, tags=["constraints"])
def update_zone(zone_id: str, body: ZoneUpdate, request: Request, db: Session = Depends(get_session)):
    return zone_out(ZoneService(db).update(zone_id, body, actor_of(request), request_id_of(request)))


@router.delete("/constraints/exclusion-zones/{zone_id}", status_code=204, tags=["constraints"])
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
                   "max_alternatives": 3, "refinement_levels": [1, 2, 3],
                   "route_rate_limit_per_minute": settings.route_rate_limit_per_minute},
        "passages": [{"id": k, "name": v.get("name", k), "supported": bool(v.get("supported", True)),
                      "bbox": v.get("bbox"), "note": v.get("note") or v.get("limitation")}
                     for k, v in CHOKEPOINTS.items()],
    }
