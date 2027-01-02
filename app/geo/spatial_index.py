import logging
import math
import os
import time
from dataclasses import dataclass
from typing import Tuple, Optional, Sequence

import numpy as np
import shapely
from shapely.geometry import Point, box, LineString
from shapely.strtree import STRtree
from shapely.ops import nearest_points

from app.geo.data_loader import _malloc_trim, data_loader
from app.geo.geometry import (
    interpolate_geodesic,
    geodesic_distance_km,
    split_antimeridian,
    densify_geodesic_polyline,
)
from app.core.concurrency import ComputeBudget
from app.core.config import settings
from app.geo import inland_waterways

logger = logging.getLogger(__name__)


def _rss_mb() -> Optional[float]:
    try:
        with open("/proc/self/statm") as f:
            return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / 2**20
    except (OSError, ValueError, IndexError):
        return None

SEAM_CLIP_PAD_DEG = 0.01
PREPARE_GEOMETRIES = os.environ.get("VOYAGEIQ_PREPARE_GEOMETRIES", "true").lower() == "true"   # benchmark toggle


@dataclass
class SnapResult:
    """Outcome of snapping a coordinate to navigable water."""
    input: Tuple[float, float]
    point: Tuple[float, float]
    ok: bool
    distance_km: float
    method: str  # "in_water" | "nudged" | "offset_search" | "coastline_boundary" | "failed"


class SpatialIndex:
    """STRtree index over water polygons with point, segment and snapping queries.

    Water polygons are the osmdata *split* product: pieces overlap slightly at tile seams, so
    point tests use "intersects any candidate" and exact segment tests use the union of the
    candidates (a segment crossing a seam is not inside any single piece).

    When the polygons come from the loader (the real dataset), the navigable inland channels of
    `app.geo.inland_waterways` (e.g. the Panama Canal, absent from the coastline product) are appended,
    so every water query sees them. Indexes built from explicit geometries (tests, tooling) get them
    only with `include_inland_waterways=True`.
    """

    def __init__(self, loader=data_loader, geometries: Optional[Sequence] = None,
                 include_inland_waterways: Optional[bool] = None):
        self.loader = loader
        self.include_inland_waterways = (geometries is None) if include_inland_waterways is None \
            else include_inland_waterways
        self.inland_waterway_count = 0
        self._tree: Optional[STRtree] = None
        self.memory_resets = 0
        self._geometries: Optional[np.ndarray] = (
            np.asarray(geometries, dtype=object) if geometries is not None else None
        )

    @classmethod
    def from_geometries(cls, geometries: Sequence, include_inland_waterways: bool = False) -> "SpatialIndex":
        """Build an index over an explicit set of water polygons (used by tests and tooling)."""
        idx = cls(loader=None, geometries=geometries, include_inland_waterways=include_inland_waterways)
        idx.initialize()
        return idx

    # ------------------------------------------------------------------ setup
    def initialize(self):
        """Build the STRtree spatial index on the water polygons."""
        if self._tree is not None:
            return
        if self._geometries is None:
            self._geometries = np.asarray(self.loader.geometries, dtype=object)
        if self.include_inland_waterways:
            extra = inland_waterways.channel_polygons()
            if extra:
                self._geometries = np.concatenate([self._geometries, np.asarray(extra, dtype=object)])
                self.inland_waterway_count = len(extra)
                logger.info(f"Added {len(extra)} inland waterway channel polygon(s) to the water polygons.")
        geoms = self._geometries
        logger.info(f"Building STRtree over {len(geoms)} water polygons...")
        if PREPARE_GEOMETRIES:
            shapely.prepare(geoms)
        self._tree = STRtree(geoms)
        logger.info("STRtree built successfully.")

    def relieve_memory(self, threshold_mb: Optional[float] = None) -> bool:
        """Drop the lazily built prepared-geometry indexes when the process grows past `threshold_mb`.

        GEOS builds an index inside a prepared polygon the first time it is used for `covers`; across many
        coastlines these indexes alone grew RSS from 3.6 GB to 7.7 GB in a full sweep, so a long-running
        server would eventually hit its memory limit. They are only a cache: re-preparing is cheap (~0.7 s)
        and indexes rebuild on demand. Must run with exclusive access (a compute-gate exit hook)."""
        threshold_mb = settings.prepared_reset_rss_mb if threshold_mb is None else threshold_mb
        if not threshold_mb or self._tree is None or not PREPARE_GEOMETRIES:
            return False
        rss_mb = _rss_mb()
        if rss_mb is None or rss_mb < threshold_mb:
            return False
        t0 = time.monotonic()
        shapely.destroy_prepared(self._geometries)
        shapely.prepare(self._geometries)
        _malloc_trim()
        self.memory_resets += 1
        logger.warning("RSS %.0f MB exceeded %.0f MB: reset prepared geometry indexes in %.2f s, RSS now %.0f MB.",
                       rss_mb, threshold_mb, time.monotonic() - t0, _rss_mb() or -1)
        return True

    @property
    def is_ready(self) -> bool:
        return self._tree is not None

    @property
    def tree(self) -> STRtree:
        if self._tree is None:
            self.initialize()
        return self._tree

    @property
    def geometries(self) -> np.ndarray:
        if self._geometries is None or self._tree is None:
            self.initialize()
        return self._geometries

    # ------------------------------------------------------------ point tests
    def points_in_water(self, lons: Sequence[float], lats: Sequence[float]) -> np.ndarray:
        """Vectorised water test: True where a point lies in (or on the boundary of) a water polygon."""
        lons = np.asarray(lons, dtype=float)
        lats = np.asarray(lats, dtype=float)
        mask = np.zeros(len(lons), dtype=bool)
        if len(lons) == 0:
            return mask
        # Bounding-box candidates from the tree, then an exact point-in-polygon test per candidate pair with
        # intersects_xy, which uses the prepared polygons (point-on-boundary counts as water, as before).
        # STRtree.query(predicate="intersects") gave the same answer without using the prepared geometry:
        # ~20 us per point against complex coastlines, which dominated cold harbour connections.
        pairs = self.tree.query(shapely.points(lons, lats))
        if pairs.size:
            pi, gi = pairs
            hit = shapely.intersects_xy(self.geometries[gi], lons[pi], lats[pi])
            mask[pi[hit]] = True
        return mask

    def is_point_in_water(self, lon: float, lat: float) -> bool:
        """Check if (lon, lat) is inside (or on the boundary of) a navigable water polygon."""
        return bool(self.points_in_water([lon], [lat])[0])

    # ----------------------------------------------------------- segment tests
    def is_edge_valid(
        self,
        p1: Tuple[float, float],
        p2: Tuple[float, float],
        max_step_km: float = settings.edge_validation_step_km
    ) -> bool:
        """Sampled validation: endpoints and geodesic samples every `max_step_km` must be in water.

        Fast, used for graph construction and search. Land narrower than the sample spacing can be
        missed; the final route gate uses `segment_in_water_exact`.
        """
        pts = interpolate_geodesic(p1, p2, max_step_km=max_step_km)
        lons = [((p[0] + 180.0) % 360.0) - 180.0 for p in pts]
        lats = [p[1] for p in pts]
        return bool(self.points_in_water(lons, lats).all())

    def segment_in_water_exact(
        self,
        p1: Tuple[float, float],
        p2: Tuple[float, float],
        piece_km: float = 20.0
    ) -> bool:
        """Exact validation: the densified geodesic p1→p2 is fully covered by water polygons.

        The geodesic is densified so each planar piece follows the true path closely; each piece is
        tested with `covers` against a single candidate first (fast path) and otherwise against the
        union of all candidates (handles split-tile seams).
        """
        # Every expensive search (connectors, refinement, validation) runs through here, so this is where a
        # request's compute budget is enforced reliably. No-op when no budget is active.
        ComputeBudget.check("exact water check")
        dense = densify_geodesic_polyline([p1, p2], max_step_km=piece_km)
        for part in split_antimeridian(dense):
            for i in range(len(part) - 1):
                a, b = part[i], part[i + 1]
                if a == b:
                    if not self.is_point_in_water(a[0], a[1]):
                        return False
                    continue
                line = LineString([a, b])
                if not self._line_covered(line):
                    return False
        return True

    def _line_covered(self, line: LineString) -> bool:
        cands = self.tree.query(line)
        if len(cands) == 0:
            return False
        geoms = self.geometries[cands]
        if shapely.covers(geoms, line).any():
            return True
        # Seam case (the line spans several split tiles): only polygons touching the line can contribute to
        # covering it, so union just those (bounding-box candidates can be many large tiles).
        geoms = geoms[shapely.intersects(geoms, line)]
        if len(geoms) < 2:
            return False
        # Only the polygons' parts near the line matter: clip each to the line's padded bounding box before
        # merging. Unioning whole coastline tiles took ~0.5 s per call on complex coasts (Baltic), dominating
        # cold harbour searches; the line lies strictly inside the box, so coverage is unchanged.
        x0, y0, x1, y1 = line.bounds
        clip = box(x0 - SEAM_CLIP_PAD_DEG, y0 - SEAM_CLIP_PAD_DEG, x1 + SEAM_CLIP_PAD_DEG, y1 + SEAM_CLIP_PAD_DEG)
        merged = shapely.union_all(shapely.intersection(geoms, clip))
        return bool(merged.covers(line))

    # --------------------------------------------------------------- snapping
    def snap(
        self,
        lon: float,
        lat: float,
        max_radius_deg: float = settings.port_snap_radius_deg
    ) -> SnapResult:
        """Snap (lon, lat) to navigable water, nudged off the coastline where possible."""
        if self.is_point_in_water(lon, lat):
            return SnapResult((lon, lat), (lon, lat), True, 0.0, "in_water")

        pt = Point(lon, lat)
        search_box = box(lon - max_radius_deg, lat - max_radius_deg,
                         lon + max_radius_deg, lat + max_radius_deg)
        candidates = self.tree.query(search_box)
        if len(candidates) == 0:
            return SnapResult((lon, lat), (lon, lat), False, 0.0, "failed")

        best_pt = None
        min_dist = float("inf")
        for idx in candidates:
            geom = self.geometries[idx]
            nearest_water_pt, _ = nearest_points(geom, pt)
            d = pt.distance(nearest_water_pt)
            if d < min_dist:
                min_dist = d
                best_pt = (nearest_water_pt.x, nearest_water_pt.y)

        if best_pt is None or min_dist > max_radius_deg:
            return SnapResult((lon, lat), (lon, lat), False, 0.0, "failed")

        def result(p, method):
            return SnapResult((lon, lat), p, True, round(geodesic_distance_km((lon, lat), p), 3), method)

        dx, dy = best_pt[0] - lon, best_pt[1] - lat
        norm = math.hypot(dx, dy)
        if norm > 1e-7:
            ux, uy = dx / norm, dy / norm
            for step in [0.015, 0.02, 0.01, 0.005]:
                nudged = (round(best_pt[0] + ux * step, 5), round(best_pt[1] + uy * step, 5))
                if self.is_point_in_water(nudged[0], nudged[1]):
                    return result(nudged, "nudged")

        for step in [0.01, 0.02, 0.005]:
            for d_x, d_y in [(0, step), (0, -step), (step, 0), (-step, 0),
                             (step, step), (-step, -step), (step, -step), (-step, step)]:
                test_coord = (round(best_pt[0] + d_x, 5), round(best_pt[1] + d_y, 5))
                if self.is_point_in_water(test_coord[0], test_coord[1]):
                    return result(test_coord, "offset_search")

        boundary = (round(best_pt[0], 5), round(best_pt[1], 5))
        if self.is_point_in_water(boundary[0], boundary[1]):
            return result(boundary, "coastline_boundary")
        return SnapResult((lon, lat), (lon, lat), False, 0.0, "failed")

    def snap_to_water(
        self,
        lon: float,
        lat: float,
        max_radius_deg: float = settings.port_snap_radius_deg
    ) -> Tuple[Tuple[float, float], bool]:
        """Backward-compatible wrapper around `snap` returning (point, ok)."""
        res = self.snap(lon, lat, max_radius_deg=max_radius_deg)
        return res.point, res.ok


# Singleton instance
spatial_index = SpatialIndex()
