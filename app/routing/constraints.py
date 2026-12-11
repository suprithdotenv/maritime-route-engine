"""Hard routing constraints: exclusion zones (polygon / geodesic circle) with buffers and validity windows.

All geometry is lon/lat (EPSG:4326). Zones are *hard* constraints: the engine removes graph nodes and
edges that touch an effective zone, filters refinement nodes/edges, checks smoothing shortcuts and
re-checks every final segment. A zone is never applied as a mere visual overlay (Roadmap Phase 1).
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np
import shapely
from pyproj import Geod, Transformer
from shapely.geometry import Polygon, MultiPolygon, Point, mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.strtree import STRtree

from app.geo.geometry import geodesic_lines

_GEOD = Geod(ellps="WGS84")

ZONE_KINDS = ("polygon", "circle")
SOURCE_TYPES = ("user", "official", "system_candidate")


class ConstraintError(ValueError):
    """Raised for invalid constraint definitions. `code` is a stable API error code."""

    def __init__(self, message: str, code: str = "INVALID_GEOMETRY", details: Optional[dict] = None):
        super().__init__(message)
        self.code = code
        self.details = details or {}


def _utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def geodesic_circle(lon: float, lat: float, radius_km: float, n_points: int = 72) -> Polygon:
    """Polygon approximating a geodesic circle (WGS84) of `radius_km` around (lon, lat)."""
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        raise ConstraintError(f"Circle centre ({lon}, {lat}) is out of range.")
    if not (0 < radius_km <= 2000):
        raise ConstraintError("Circle radius must be > 0 and <= 2000 km.")
    az = np.linspace(0.0, 360.0, n_points, endpoint=False)
    lons, lats, _ = _GEOD.fwd(np.full(n_points, lon), np.full(n_points, lat), az,
                              np.full(n_points, radius_km * 1000.0))
    lons = np.asarray(lons)
    if lons.max() - lons.min() > 180.0:
        raise ConstraintError(
            "Zones crossing the antimeridian (±180°) are not supported yet; split the zone in two.",
            code="UNSUPPORTED_GEOMETRY",
        )
    if np.abs(lats).max() > 89.0:
        raise ConstraintError("Zones reaching the poles are not supported.", code="UNSUPPORTED_GEOMETRY")
    return Polygon(list(zip(lons.tolist(), list(lats))))


def buffer_km(geom: BaseGeometry, distance_km: float) -> BaseGeometry:
    """Buffer a lon/lat geometry by a metric distance using a local azimuthal-equidistant projection."""
    if distance_km <= 0:
        return geom
    c = geom.centroid
    aeqd = f"+proj=aeqd +lat_0={c.y} +lon_0={c.x} +datum=WGS84 +units=m +no_defs"
    fwd = Transformer.from_crs("EPSG:4326", aeqd, always_xy=True).transform
    inv = Transformer.from_crs(aeqd, "EPSG:4326", always_xy=True).transform
    projected = shapely.transform(geom, lambda x, y: fwd(x, y), interleaved=False)
    buffered = projected.buffer(distance_km * 1000.0, quad_segs=16)
    return shapely.transform(buffered, lambda x, y: inv(x, y), interleaved=False)


def build_zone_geometry(
    kind: str,
    *,
    coordinates: Optional[Sequence[Sequence[float]]] = None,
    center: Optional[Sequence[float]] = None,
    radius_km: Optional[float] = None,
    buffer_distance_km: float = 0.0,
) -> BaseGeometry:
    """Validate a zone definition and return its effective (buffered) lon/lat geometry."""
    if kind not in ZONE_KINDS:
        raise ConstraintError(f"Unknown zone kind '{kind}'. Expected one of {ZONE_KINDS}.")
    if buffer_distance_km < 0 or buffer_distance_km > 500:
        raise ConstraintError("buffer_km must be between 0 and 500.")

    if kind == "circle":
        if center is None or radius_km is None or len(center) != 2:
            raise ConstraintError("Circle zones require center [lon, lat] and radius_km.")
        geom: BaseGeometry = geodesic_circle(float(center[0]), float(center[1]), float(radius_km))
    else:
        if not coordinates or len(coordinates) < 3:
            raise ConstraintError("Polygon zones require at least 3 [lon, lat] vertices.")
        ring = [(float(c[0]), float(c[1])) for c in coordinates]
        for lon, lat in ring:
            if not (-180 <= lon <= 180 and -90 <= lat <= 90):
                raise ConstraintError(f"Vertex ({lon}, {lat}) is out of range.")
        lons = [p[0] for p in ring]
        if max(lons) - min(lons) > 180.0:
            raise ConstraintError(
                "Zones spanning more than 180° of longitude (or crossing the antimeridian) are not supported.",
                code="UNSUPPORTED_GEOMETRY",
            )
        if ring[0] == ring[-1]:
            ring = ring[:-1]
        if len(set(ring)) < 3:
            raise ConstraintError("Polygon zones require at least 3 distinct vertices.")
        geom = Polygon(ring)
        if not geom.is_valid:
            raise ConstraintError(
                f"Polygon is invalid ({shapely.is_valid_reason(geom)}); vertices must not self-intersect.",
                details={"reason": shapely.is_valid_reason(geom)},
            )
        if geom.area <= 0:
            raise ConstraintError("Polygon has zero area.")

    if buffer_distance_km > 0:
        # Reject buffers that would reach the antimeridian or the poles *before* projecting (QA-001):
        # the AEQD round-trip wraps such outlines into invalid, globe-spanning polygons.
        minx, miny, maxx, maxy = geom.bounds
        lat_margin = buffer_distance_km / 110.5 + 0.05
        top = min(89.9, max(abs(miny), abs(maxy)) + lat_margin)
        lon_margin = buffer_distance_km / (111.32 * max(0.01, np.cos(np.radians(top)))) + 0.05
        if top >= 89.0:
            raise ConstraintError("Buffered zone would reach the pole; not supported.", code="UNSUPPORTED_GEOMETRY")
        if minx - lon_margin <= -180.0 or maxx + lon_margin >= 180.0:
            raise ConstraintError("Buffered zone would cross the antimeridian (±180°); split the zone in two.",
                                  code="UNSUPPORTED_GEOMETRY")
        geom = buffer_km(geom, buffer_distance_km)
        bx0, _, bx1, by1 = geom.bounds
        if not geom.is_valid or bx1 - bx0 > 180.0 or abs(by1) > 89.5:
            raise ConstraintError("Buffered zone geometry is invalid.", code="UNSUPPORTED_GEOMETRY")
    return geom


@dataclass
class ExclusionZone:
    """An exclusion zone in effective (already buffered) lon/lat geometry."""
    id: str
    name: str
    geometry: BaseGeometry
    kind: str = "polygon"
    source_type: str = "user"
    reason: str = ""
    buffer_km: float = 0.0
    valid_from: Optional[datetime] = None
    valid_to: Optional[datetime] = None
    active: bool = True
    spec: Dict[str, Any] = field(default_factory=dict)

    def is_effective(self, at: datetime) -> bool:
        at = _utc(at)
        if not self.active:
            return False
        vf, vt = _utc(self.valid_from), _utc(self.valid_to)
        if vf is not None and at < vf:
            return False
        if vt is not None and at >= vt:
            return False
        return True

    def overlaps(self, start: datetime, end: datetime) -> bool:
        """Active and in force at any instant of [start, end)."""
        if not self.active:
            return False
        vf, vt = _utc(self.valid_from), _utc(self.valid_to)
        return (vf is None or vf < _utc(end)) and (vt is None or vt > _utc(start))

    def to_summary(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "source_type": self.source_type,
            "buffer_km": self.buffer_km,
            "valid_from": self.valid_from.isoformat() if self.valid_from else None,
            "valid_to": self.valid_to.isoformat() if self.valid_to else None,
        }


class ConstraintSet:
    """The set of zones effective at a given time, with fast spatial checks."""

    def __init__(self, zones: Iterable[ExclusionZone] = (), at_time: Optional[datetime] = None,
                 window: Optional[Tuple[datetime, datetime]] = None):
        """Zones effective at `at_time` or, if `window` is given, at any time within [start, end)."""
        self.at_time = _utc(at_time) or datetime.now(timezone.utc)
        self.window = (_utc(window[0]), _utc(window[1])) if window else None
        all_zones = list(zones)
        eff = (lambda z: z.overlaps(*self.window)) if self.window else (lambda z: z.is_effective(self.at_time))
        self.ignored = [z for z in all_zones if not eff(z)]
        self.zones: List[ExclusionZone] = [z for z in all_zones if eff(z)]
        self._geoms = np.asarray([z.geometry for z in self.zones], dtype=object)
        if len(self._geoms):
            shapely.prepare(self._geoms)
        self._tree = STRtree(self._geoms) if len(self._geoms) else None

    @property
    def is_empty(self) -> bool:
        return not self.zones

    def fingerprint(self) -> str:
        payload = [(z.id, z.geometry.wkb_hex) for z in self.zones]
        return hashlib.sha256(json.dumps(payload).encode()).hexdigest()[:16]

    def point_violations(self, lon: float, lat: float) -> List[str]:
        if self._tree is None:
            return []
        idx = self._tree.query(Point(lon, lat), predicate="intersects")
        return [self.zones[i].id for i in sorted(idx)]

    def points_blocked(self, lons: Sequence[float], lats: Sequence[float]) -> np.ndarray:
        mask = np.zeros(len(lons), dtype=bool)
        if self._tree is None or len(lons) == 0:
            return mask
        pairs = self._tree.query(shapely.points(np.asarray(lons, float), np.asarray(lats, float)),
                                 predicate="intersects")
        if pairs.size:
            mask[np.unique(pairs[0])] = True
        return mask

    def lines_blocked(self, lines: Sequence) -> np.ndarray:
        """Vectorised: True for each (Multi)LineString intersecting any effective zone."""
        mask = np.zeros(len(lines), dtype=bool)
        if self._tree is None or len(lines) == 0:
            return mask
        pairs = self._tree.query(np.asarray(lines, dtype=object), predicate="intersects")
        if pairs.size:
            mask[np.unique(pairs[0])] = True
        return mask

    def segment_violations(self, p1: Tuple[float, float], p2: Tuple[float, float],
                           step_km: float = 10.0) -> List[str]:
        """Zone ids intersected by the densified geodesic between p1 and p2."""
        if self._tree is None:
            return []
        hit = set()
        for line in geodesic_lines([p1, p2], max_step_km=step_km):
            for i in self._tree.query(line, predicate="intersects"):
                hit.add(self.zones[int(i)].id)
        return sorted(hit)

    def segment_ok(self, p1: Tuple[float, float], p2: Tuple[float, float]) -> bool:
        return not self.segment_violations(p1, p2)

    def summary(self) -> Dict[str, Any]:
        return {
            "evaluated_at": self.at_time.isoformat(),
            "evaluated_window": [t.isoformat() for t in self.window] if self.window else None,
            "applied_zones": [z.to_summary() for z in self.zones],
            "ignored_zones": [
                {**z.to_summary(), "ignored_reason": "inactive" if not z.active else "outside validity window"}
                for z in self.ignored
            ],
        }


def zone_geojson(zone: ExclusionZone) -> Dict[str, Any]:
    return mapping(zone.geometry)


def geometry_from_geojson(obj: Dict[str, Any]) -> BaseGeometry:
    g = shape(obj)
    if not isinstance(g, (Polygon, MultiPolygon)):
        raise ConstraintError("Zone geometry must be a Polygon or MultiPolygon.")
    return g
