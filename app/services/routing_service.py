"""Legacy single-route service (`POST /route`, `/route/debug`), now backed by the Phase-1 RouteEngine.

Behavioural change vs. the MVP (deliberate, see planning.md P1-GEO-2): a route that fails segment-level
validation is no longer returned with a warning; the response reports `route_found=false` instead.
"""
import logging
import time
from typing import Dict, Any, Tuple

from app.routing.engine import route_engine, RouteEngine

logger = logging.getLogger(__name__)


class RoutingService:
    def __init__(self, engine: RouteEngine = route_engine):
        self.engine = engine

    def calculate_route(
        self,
        origin: Tuple[float, float],
        destination: Tuple[float, float],
        refinement_level: int = 1,
        include_debug: bool = False
    ) -> Dict[str, Any]:
        t0 = time.time()
        for name, (lon, lat) in (("Origin", origin), ("Destination", destination)):
            if not (-180 <= lon <= 180 and -90 <= lat <= 90):
                raise ValueError(f"{name} coordinates ({lon}, {lat}) out of valid geographic range.")

        res = self.engine.generate_candidates(origin, destination, refinement_level=refinement_level,
                                              max_alternatives=1)
        g = self.engine.graph.graph
        base: Dict[str, Any] = {
            "global_nodes_count": g.number_of_nodes(),
            "global_edges_count": g.number_of_edges(),
            "warnings": list(res.get("warnings", [])),
        }
        if res["status"] != "ok":
            out = {**base, "route_found": False, "coordinates": [], "total_distance_km": 0.0,
                   "regional_nodes_count": 0, "regional_edges_count": 0, "refinement_level_reached": 0,
                   "traversed_chokepoints": [], "error_detail": res.get("message")}
            if include_debug:
                out["debug"] = {"reason_code": res.get("reason_code"), "failure_details": res.get("failure_details"),
                                "snapping": res.get("snapping"), "timings_ms": res.get("timings_ms"),
                                "computation_time_ms": round((time.time() - t0) * 1000, 1)}
            return out

        c = res["candidates"][0]
        base["warnings"].extend(c["warnings"])
        out = {
            **base,
            "route_found": True,
            "coordinates": c["coordinates"],
            "total_distance_km": c["distance_km"],
            "regional_nodes_count": c["regional_nodes_count"],
            "regional_edges_count": c["regional_edges_count"],
            "refinement_level_reached": refinement_level,
            # Legacy contract (MVP): passage display names; /api/v1 exposes ids and names separately.
            "traversed_chokepoints": [p["name"] for p in c["traversed_passages"]],
            "error_detail": None,
        }
        if include_debug:
            out["debug"] = {
                "coarse_route": c["coarse_coordinates"],
                "coarse_distance_km": c["coarse_distance_km"],
                "refined_route": c["coordinates"],
                "validation": c["validation"],
                "snapping": res["snapping"],
                "timings_ms": res["timings_ms"],
                "versions": res["versions"],
                "computation_time_ms": round((time.time() - t0) * 1000, 1),
            }
        return out


routing_service = RoutingService()
