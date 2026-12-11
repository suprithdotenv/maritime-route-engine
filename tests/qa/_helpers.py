"""QA helpers: synthetic worlds and an INDEPENDENT route-safety oracle.

The oracle deliberately does not reuse SpatialIndex / RouteValidator / ConstraintSet code: it densifies every
returned segment along its WGS84 geodesic every 0.5 km (pyproj directly) and tests the points against the raw
shapely water / zone geometries. A bug shared by the engine and its own validator is therefore still caught.
"""
from __future__ import annotations

import math
from typing import Iterable, List, Sequence, Tuple

import numpy as np
import shapely
from pyproj import Geod
from shapely.geometry.base import BaseGeometry

from app.geo.spatial_index import SpatialIndex
from app.routing.engine import RouteEngine
from app.routing.global_graph import GlobalRoutingGraph
from app.routing.regional_refinement import RegionalRouteRefiner
from app.routing.route_validation import RouteValidator

GEOD = Geod(ellps="WGS84")
REASON_CODES = {"PORT_NOT_SNAPPABLE", "CONSTRAINT_CONFLICT", "PORT_NOT_CONNECTABLE", "NO_FEASIBLE_ROUTE",
                "VALIDATION_FAILED"}


def make_engine(pieces: Sequence[BaseGeometry], passages=None, step: float = 3.0,
                lat_range: Tuple[float, float] = (-38.5, 39.0), refiner=None):
    si = SpatialIndex.from_geometries(list(pieces))
    graph = GlobalRoutingGraph(cache_path=None, grid_step_deg=step, spatial=si, lat_range=lat_range,
                               dataset_fingerprint="qa-synthetic", passages=passages or {})
    graph.load_or_build()
    engine = RouteEngine(spatial=si, graph=graph, refiner=refiner or RegionalRouteRefiner(),
                         validator=RouteValidator(spatial=si))
    return si, graph, engine


def densify(a, b, step_km: float = 0.5) -> np.ndarray:
    d_km = GEOD.inv(a[0], a[1], b[0], b[1])[2] / 1000.0
    n = int(d_km / step_km)
    mid = GEOD.npts(a[0], a[1], b[0], b[1], n) if n > 0 else []
    pts = np.asarray([tuple(a)] + [tuple(p) for p in mid] + [tuple(b)], dtype=float)
    pts[:, 0] = ((pts[:, 0] + 180.0) % 360.0) - 180.0
    return pts


def segment_violations(a, b, water: BaseGeometry, zones: Iterable[BaseGeometry] = ()) -> List[str]:
    pts = densify(a, b)
    p = shapely.points(pts[:, 0], pts[:, 1])
    # -180 and +180 are the same meridian; test both representations for points on it
    alt = shapely.points(np.where(pts[:, 0] == -180.0, 180.0, pts[:, 0]), pts[:, 1])
    problems = []
    wet = shapely.covers(water, p) | shapely.covers(water, alt)
    if not wet.all():
        problems.append(f"land at {pts[~wet][0].tolist()}")
    for i, z in enumerate(zones):
        hit = shapely.intersects(z, p)
        if hit.any():
            problems.append(f"zone#{i} at {pts[hit][0].tolist()}")
    return problems


def assert_route_safe(coords, water: BaseGeometry, zones: Iterable[BaseGeometry] = ()):
    zones = list(zones)
    shapely.prepare(water)
    for a, b in zip(coords, coords[1:]):
        bad = segment_violations(a, b, water, zones)
        assert not bad, f"segment {a}->{b}: {bad}"


def assert_continuity(res: dict):
    """Structural guarantees of a status=ok result."""
    snapped = [tuple(s["snapped"]) for s in res["snapping"]]
    for c in res["candidates"]:
        coords = [tuple(p) for p in c["coordinates"]]
        assert len(coords) >= 2
        assert all(math.isfinite(x) and math.isfinite(y) and -180 <= x <= 180 and -90 <= y <= 90
                   for x, y in coords), "non-finite or out-of-range coordinate"
        assert coords[0] == snapped[0], "route does not start at the snapped origin"
        assert coords[-1] == snapped[-1], "route does not end at the snapped destination"
        idx = [coords.index(p) for p in snapped]          # every snapped point is a route vertex …
        assert idx == sorted(idx), "waypoints visited out of order"   # … in request order
        assert len(c["legs"]) == len(snapped) - 1
        total = 0.0
        for a, b in zip(coords, coords[1:]):
            seg = GEOD.inv(a[0], a[1], b[0], b[1])[2] / 1000.0
            total += seg
            if abs(a[0] - b[0]) > 180:                     # an antimeridian crossing must be a short hop
                assert seg < 2000, f"spurious antimeridian jump {a}->{b}"
        assert abs(total - c["distance_km"]) <= max(1.0, 0.005 * total)
        assert c["validation"]["is_valid"] is True


def assert_structured_failure(res: dict):
    assert res["status"] == "no_feasible_route"
    assert res["reason_code"] in REASON_CODES, res.get("reason_code")
    assert isinstance(res.get("message"), str) and res["message"]
    assert res["candidates"] == [] and res["returned_alternatives"] == 0
