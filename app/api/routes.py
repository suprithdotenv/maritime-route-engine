import logging
from fastapi import APIRouter, Depends, HTTPException, status
from app.core.config import settings
from app.api.schemas import (
    RootResponse,
    HealthResponse,
    RouteRequest,
    RouteResponse,
    RouteDebugResponse
)
from app.geo.data_loader import data_loader
from app.geo.spatial_index import spatial_index
from app.routing.global_graph import global_graph
from app.routing.chokepoints import get_supported_chokepoints, get_unsupported_chokepoints
from app.api.v1.router import rate_limit
from app.services.routing_service import routing_service

logger = logging.getLogger(__name__)
router = APIRouter()


@router.get("/", response_model=RootResponse)
def get_root():
    """Return API metadata, status, and supported functionality."""
    return RootResponse(
        app_name=settings.app_name,
        version=settings.app_version,
        status="online",
        supported_functionality=[
            "Global maritime shortest-path routing (Dijkstra / A*)",
            "Geodesic distance calculation on WGS84 ellipsoid",
            "Geometric validation against OpenStreetMap water polygons",
            "Regional corridor route refinement without global graph blowup",
            "Narrow-strait and canal navigation (Suez Canal, Malacca, Hormuz, Dover, Gibraltar, Bab-el-Mandeb)",
            "Chokepoint dataset limitation reporting (Panama Canal freshwater locks)",
            "Line-of-sight nautical route smoothing and shortcutting",
            "Versioned API under /api/v1 (see /docs)",
        ]
    )


@router.get("/health", response_model=HealthResponse)
def get_health():
    """Return application health, data load status, and graph dimensions."""
    geoms = data_loader._geometries if hasattr(data_loader, "_geometries") else None
    data_loaded = (geoms is not None and len(geoms) > 0)
    features_count = len(geoms) if data_loaded else 0

    graph_loaded = global_graph.is_loaded
    g = global_graph.graph if graph_loaded else None
    graph_nodes = g.number_of_nodes() if graph_loaded else 0
    graph_edges = g.number_of_edges() if graph_loaded else 0

    supported = list(get_supported_chokepoints().keys())
    unsupported = list(get_unsupported_chokepoints().keys())

    return HealthResponse(
        status="healthy" if (data_loaded and graph_loaded and spatial_index.is_ready) else "degraded",
        data_loaded=data_loaded,
        features_count=features_count,
        graph_loaded=graph_loaded,
        graph_nodes=graph_nodes,
        graph_edges=graph_edges,
        supported_chokepoints=supported,
        unsupported_chokepoints=unsupported
    )


def _require_ready():
    eng = routing_service.engine
    if not (eng.spatial.is_ready and eng.graph.is_loaded):
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="Routing engine is still loading. Retry shortly.",
                            headers={"Retry-After": "10"})


def _compute(request: RouteRequest, include_debug: bool) -> dict:
    _require_ready()
    try:
        return routing_service.calculate_route(
            origin=(request.origin.lon, request.origin.lat),
            destination=(request.destination.lon, request.destination.lat),
            refinement_level=request.refinement_level,
            include_debug=include_debug,
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    # EngineBusy / BudgetExceeded / unexpected errors are mapped by app.api.errors (503 / 503 / 500 without
    # internal details); they must not be swallowed here.


@router.post("/route", response_model=RouteResponse, dependencies=[Depends(rate_limit)])
def calculate_route(request: RouteRequest):
    """Compute the shortest maritime route between origin and destination (legacy MVP endpoint;
    new clients should use POST /api/v1/routes/candidates)."""
    return RouteResponse(**_compute(request, include_debug=False))


@router.post("/route/debug", response_model=RouteDebugResponse, dependencies=[Depends(rate_limit)])
def calculate_route_debug(request: RouteRequest):
    """Compute a route with diagnostic data. Disabled in production (VOYAGEIQ_ENABLE_DEBUG_ENDPOINTS)."""
    if not settings.enable_debug_endpoints:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")
    return RouteDebugResponse(**_compute(request, include_debug=True))
