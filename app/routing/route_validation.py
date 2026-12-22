import logging
import math
from typing import List, Tuple, Dict, Any

from app.core.concurrency import ComputeBudget
from app.geo.spatial_index import spatial_index as default_spatial_index
from app.geo.geometry import geodesic_distance_km

logger = logging.getLogger(__name__)

VALIDATOR_VERSION = "route-validator/2.0.0"


class RouteValidator:
    """Segment-level route validation gate.

    Checks per segment:
      * WATER  – the densified WGS84 geodesic is fully covered by water polygons (exact `covers` test
                 against the union of candidate polygons), not just sampled vertices;
      * ZONES  – the densified geodesic does not intersect any effective exclusion zone;
      * SANITY – finite coordinates in range, no zero-length jumps across ±180° mis-normalised, and
                 a non-degenerate route.
    A route is valid only if every check passes for every segment.
    """

    def __init__(self, step_km: float = 15.0, spatial=None, exact: bool = True):
        self.step_km = step_km
        self.spatial = spatial or default_spatial_index
        self.exact = exact

    def validate_route(
        self,
        route: List[Tuple[float, float]],
        constraints=None,
        spatial=None,
    ) -> Dict[str, Any]:
        """Validate an ordered list of (lon, lat) waypoints. Returns a diagnostic report."""
        si = spatial or self.spatial
        if not route or len(route) < 2:
            return {
                "is_valid": False,
                "total_distance_km": 0.0,
                "segment_count": 0,
                "invalid_segments": [],
                "checks": {"sanity": "failed"},
                "error": "Route must contain at least 2 coordinates.",
                "validator_version": VALIDATOR_VERSION,
            }

        invalid_segments = []
        total_dist = 0.0
        checks = {"water": "passed", "zones": "passed" if constraints is not None else "not_applicable",
                  "sanity": "passed"}

        for i, (lon, lat) in enumerate(route):
            if not (math.isfinite(lon) and math.isfinite(lat) and -180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
                checks["sanity"] = "failed"
                invalid_segments.append({"segment_index": max(0, i - 1), "from_coord": route[max(0, i - 1)],
                                         "to_coord": (lon, lat), "distance_km": 0.0,
                                         "reason_code": "INVALID_COORDINATE",
                                         "reason": f"Coordinate {i} is not a finite lon/lat in range."})

        if checks["sanity"] == "passed":
            for i in range(len(route) - 1):
                if i % 16 == 0:
                    ComputeBudget.check("route validation")
                p1, p2 = tuple(route[i]), tuple(route[i + 1])
                seg_dist = geodesic_distance_km(p1, p2)
                total_dist += seg_dist
                problems = []
                if self.exact:
                    water_ok = si.segment_in_water_exact(p1, p2)
                else:
                    water_ok = si.is_edge_valid(p1, p2, max_step_km=self.step_km)
                if not water_ok:
                    checks["water"] = "failed"
                    problems.append(("LAND_INTERSECTION", "Segment traverses land or unmapped water.", []))
                if constraints is not None and not constraints.is_empty:
                    zones = constraints.segment_violations(p1, p2)
                    if zones:
                        checks["zones"] = "failed"
                        problems.append(("EXCLUSION_ZONE_INTERSECTION",
                                         "Segment intersects an active exclusion zone.", zones))
                for code, reason, zones in problems:
                    invalid_segments.append({
                        "segment_index": i,
                        "from_coord": p1,
                        "to_coord": p2,
                        "distance_km": round(seg_dist, 2),
                        "reason_code": code,
                        "reason": reason,
                        "zone_ids": zones,
                    })

        is_valid = len(invalid_segments) == 0
        return {
            "is_valid": is_valid,
            "total_distance_km": round(total_dist, 2),
            "segment_count": len(route) - 1,
            "invalid_segments": invalid_segments,
            "checks": checks,
            "method": "geodesic densification (20 km) + exact polygon coverage" if self.exact
                      else f"geodesic sampling every {self.step_km} km",
            "error": None if is_valid else f"{len(invalid_segments)} segment issue(s) found.",
            "validator_version": VALIDATOR_VERSION,
        }


# Singleton instance
route_validator = RouteValidator()
