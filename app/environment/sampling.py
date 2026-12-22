"""Sample a route at regular geodesic intervals with constant-speed ETAs (stated assumption)."""
from datetime import datetime, timedelta
from typing import List, Sequence, Tuple

from app.environment.models import RouteSample
from app.geo.geometry import geodesic_distance_km, interpolate_geodesic, normalize_lon

KM_PER_NM = 1.852


def sample_route(coords: Sequence[Tuple[float, float]], departure: datetime, speed_kn: float,
                 step_km: float = 100.0, max_samples: int = 400) -> List[RouteSample]:
    if speed_kn <= 0:
        raise ValueError("speed_kn must be positive")
    if len(coords) < 2:
        raise ValueError("route needs at least 2 coordinates")
    total = sum(geodesic_distance_km(a, b) for a, b in zip(coords, coords[1:]))
    step = max(step_km, total / max(1, max_samples - 1))
    speed_kmh = speed_kn * KM_PER_NM
    out: List[RouteSample] = []
    acc = 0.0
    next_at = 0.0
    for a, b in zip(coords, coords[1:]):
        seg = geodesic_distance_km(a, b)
        pts = interpolate_geodesic(a, b, max_step_km=min(step, 25.0))
        prev = pts[0]
        d_in = 0.0
        for p in pts:
            d_in += geodesic_distance_km(prev, p) if p is not prev else 0.0
            prev = p
            pos = acc + d_in
            if pos + 1e-6 >= next_at:
                out.append(RouteSample(len(out), normalize_lon(p[0]), p[1], round(pos, 2),
                                       departure + timedelta(hours=pos / speed_kmh)))
                next_at += step
        acc += seg
    last = coords[-1]
    if not out or abs(out[-1].distance_from_start_km - total) > 1.0:
        out.append(RouteSample(len(out), normalize_lon(last[0]), last[1], round(total, 2),
                               departure + timedelta(hours=total / speed_kmh)))
    return out
