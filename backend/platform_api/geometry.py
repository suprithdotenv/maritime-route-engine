"""Route polylines ([lon, lat], WGS84) measured along geodesics. Pure.

Every vertex is kept and none is moved, because the route engine validated exactly this line against the coast.
Edges may cross the antimeridian."""
import bisect
import math
from dataclasses import dataclass

from pyproj import Geod

GEOD = Geod(ellps="WGS84")
M_PER_NM = 1852.0
Point = list[float]


def distance_nm(a, b) -> float:
    return GEOD.inv(a[0], a[1], b[0], b[1])[2] / M_PER_NM


def normalize_lon(lon: float) -> float:
    return (lon + 180) % 360 - 180


@dataclass(frozen=True)
class Segment:
    index: int
    coordinates: list[Point]        # both ends included
    start_nm: float
    end_nm: float
    heading_deg: float

    @property
    def distance_nm(self) -> float:
        return self.end_nm - self.start_nm


class Route:
    def __init__(self, coordinates):
        self.points: list[Point] = []
        for c in coordinates:
            if not self.points or distance_nm(self.points[-1], c) > 1e-6:       # drop repeated vertices
                self.points.append([float(c[0]), float(c[1])])
        if len(self.points) < 2:
            raise ValueError("A route needs at least two distinct points")
        self.cumulative = [0.0]
        for a, b in zip(self.points, self.points[1:]):
            self.cumulative.append(self.cumulative[-1] + distance_nm(a, b))

    @property
    def length_nm(self) -> float:
        return self.cumulative[-1]

    def segments(self, target_nm: float, max_segments: int) -> list[Segment]:
        """Equal stretches of about `target_nm`; longer ones when the route would need more than `max_segments`."""
        n = min(max_segments, max(1, math.ceil(self.length_nm / target_nm - 1e-9)))
        out = []
        for i in range(n):
            a = self.length_nm * i / n
            b = self.length_nm if i == n - 1 else self.length_nm * (i + 1) / n
            line = self.slice(a, b)
            out.append(Segment(i, line, a, b, _heading(line)))
        return out

    def slice(self, from_nm: float, to_nm: float) -> list[Point]:
        between = [p for p, d in zip(self.points, self.cumulative) if from_nm + 1e-6 < d < to_nm - 1e-6]
        return [self.point_at(from_nm), *between, self.point_at(to_nm)]

    def point_at(self, nm: float) -> Point:
        if nm <= 0:
            return self.points[0]
        if nm >= self.length_nm:
            return self.points[-1]
        i = bisect.bisect_right(self.cumulative, nm) - 1
        a, b = self.points[i], self.points[i + 1]
        azimuth = GEOD.inv(a[0], a[1], b[0], b[1])[0]
        lon, lat, _ = GEOD.fwd(a[0], a[1], azimuth, (nm - self.cumulative[i]) * M_PER_NM)
        return [normalize_lon(lon), lat]

    def project(self, p) -> tuple[float, float]:
        """(distance along the route, distance off it) of the closest route point, in nm."""
        best, along = math.inf, 0.0
        cos = math.cos(math.radians(p[1]))
        for i, (a, b) in enumerate(zip(self.points, self.points[1:])):
            ax, ay = normalize_lon(a[0] - p[0]) * cos, a[1] - p[1]
            dx, dy = normalize_lon(b[0] - a[0]) * cos, b[1] - a[1]
            len2 = dx * dx + dy * dy
            t = 0.0 if len2 == 0 else min(1.0, max(0.0, -(ax * dx + ay * dy) / len2))
            d2 = (ax + t * dx) ** 2 + (ay + t * dy) ** 2
            if d2 < best:
                best, along = d2, self.cumulative[i] + t * (self.cumulative[i + 1] - self.cumulative[i])
        return along, distance_nm(p, self.point_at(along))


def _heading(line: list[Point]) -> float:
    a, b = line[0], line[-1]
    if distance_nm(a, b) < 1e-3:        # a loop: fall back to the first edge
        b = line[1]
    return GEOD.inv(a[0], a[1], b[0], b[1])[0] % 360


def split_antimeridian(line: list[Point]) -> list[list[Point]]:
    """Planar parts of a line. One crossing the antimeridian is cut there instead of spanning the whole map."""
    parts, part = [], [line[0]]
    for a, b in zip(line, line[1:]):
        if abs(b[0] - a[0]) > 180:
            side = 180.0 if a[0] > 0 else -180.0
            span = abs(normalize_lon(b[0] - a[0]))
            lat = a[1] if span == 0 else a[1] + (b[1] - a[1]) * abs(side - a[0]) / span
            parts.append([*part, [side, lat]])
            part = [[-side, lat]]
        part.append(b)
    return [*parts, part]
