import math
from typing import List, Tuple
from pyproj import Geod
from shapely.geometry import LineString, Polygon, MultiPolygon

_GEOD = Geod(ellps="WGS84")


def geodesic_distance_km(p1: Tuple[float, float], p2: Tuple[float, float]) -> float:
    """Calculate the geodesic (great-circle) distance in kilometres between two (lon, lat) points.

    Uses the WGS84 reference ellipsoid.
    """
    lon1, lat1 = p1
    lon2, lat2 = p2
    if abs(lon1 - lon2) < 1e-9 and abs(lat1 - lat2) < 1e-9:
        return 0.0
    _, _, distance_m = _GEOD.inv(lon1, lat1, lon2, lat2)
    return distance_m / 1000.0


def interpolate_geodesic(
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    max_step_km: float = 20.0
) -> List[Tuple[float, float]]:
    """Interpolate intermediate coordinates along the geodesic path between p1 and p2.

    Returns an ordered list of points including p1 and p2.
    """
    lon1, lat1 = p1
    lon2, lat2 = p2
    total_dist_km = geodesic_distance_km(p1, p2)

    if total_dist_km <= max_step_km or total_dist_km < 1e-3:
        return [p1, p2]

    num_intervals = math.ceil(total_dist_km / max_step_km)
    npts = num_intervals - 1

    try:
        pts = _GEOD.npts(lon1, lat1, lon2, lat2, npts)
        result = [p1] + pts + [p2]
    except Exception:
        # Fallback to linear interpolation in lon/lat if Geod fails
        result = [p1]
        for i in range(1, num_intervals):
            frac = i / num_intervals
            result.append((lon1 + frac * (lon2 - lon1), lat1 + frac * (lat2 - lat1)))
        result.append(p2)

    return result


def route_total_distance_km(coords: List[Tuple[float, float]]) -> float:
    """Calculate the cumulative geodesic distance in kilometres along an ordered sequence of coordinates."""
    if len(coords) < 2:
        return 0.0
    total = 0.0
    for i in range(len(coords) - 1):
        total += geodesic_distance_km(coords[i], coords[i + 1])
    return total


def create_corridor_polygon(
    route_coords: List[Tuple[float, float]],
    buffer_km: float = 150.0
) -> Polygon:
    """Create a corridor polygon surrounding the route coordinates buffered by buffer_km.

    Buffer distance is converted to degrees (~111 km/deg).
    """
    if len(route_coords) == 1:
        p = route_coords[0]
        line = LineString([p, p])
    else:
        line = LineString(route_coords)

    buffer_deg = buffer_km / 111.0
    # Buffer the line
    corridor = line.buffer(buffer_deg, cap_style=1, join_style=1)
    return corridor


# ---------------------------------------------------------------------------
# Antimeridian utilities (Phase 1, ADR-08)
# ---------------------------------------------------------------------------

def normalize_lon(lon: float) -> float:
    """Normalise a longitude to the range [-180, 180)."""
    x = ((float(lon) + 180.0) % 360.0) - 180.0
    # Map +180 exactly to -180 consistently
    return -180.0 if x >= 180.0 else x


def crosses_antimeridian(p1: Tuple[float, float], p2: Tuple[float, float]) -> bool:
    """True when the shortest connection between two normalised points crosses ±180°."""
    return abs(p2[0] - p1[0]) > 180.0


def split_antimeridian(coords: List[Tuple[float, float]]) -> List[List[Tuple[float, float]]]:
    """Split a lon/lat polyline into parts that never jump across the ±180° meridian.

    Consecutive points whose longitude difference exceeds 180° are treated as crossing the
    antimeridian; an interpolated crossing point is inserted at +180/-180 on either side so
    planar (Shapely) operations on each part follow the real path. Latitude at the crossing is
    interpolated linearly in unwrapped longitude, which is accurate for densified inputs.
    """
    if len(coords) < 2:
        return [list(coords)]
    parts: List[List[Tuple[float, float]]] = [[coords[0]]]
    for i in range(1, len(coords)):
        a = coords[i - 1]
        b = coords[i]
        if crosses_antimeridian(a, b):
            # Unwrap b relative to a
            b_lon_unwrapped = b[0] + 360.0 if b[0] < a[0] else b[0] - 360.0
            edge = 180.0 if b_lon_unwrapped > a[0] else -180.0
            span = b_lon_unwrapped - a[0]
            frac = (edge - a[0]) / span if abs(span) > 1e-12 else 0.5
            lat_c = a[1] + frac * (b[1] - a[1])
            parts[-1].append((edge, lat_c))
            parts.append([(-edge, lat_c), b])
        else:
            parts[-1].append(b)
    return parts


def densify_geodesic_polyline(
    coords: List[Tuple[float, float]],
    max_step_km: float = 10.0
) -> List[Tuple[float, float]]:
    """Densify every segment of a polyline along its WGS84 geodesic (no duplicate joints)."""
    if len(coords) < 2:
        return list(coords)
    out: List[Tuple[float, float]] = [coords[0]]
    for i in range(len(coords) - 1):
        pts = interpolate_geodesic(coords[i], coords[i + 1], max_step_km=max_step_km)
        out.extend((normalize_lon(p[0]), p[1]) for p in pts[1:])
    return out


def geodesic_lines(
    coords: List[Tuple[float, float]],
    max_step_km: float = 10.0
) -> List[LineString]:
    """Densified, antimeridian-split LineStrings representing the geodesic path of a polyline."""
    dense = densify_geodesic_polyline(coords, max_step_km=max_step_km)
    lines = []
    for part in split_antimeridian(dense):
        if len(part) >= 2:
            lines.append(LineString(part))
        elif len(part) == 1:
            lines.append(LineString([part[0], part[0]]))
    return lines
