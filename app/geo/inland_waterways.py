"""Navigable inland channels that the coastline water polygons do not contain (currently: the Panama Canal).

The routing water geometry is the OSM coastline water-polygon product: sea-level salt water only. A canal whose
summit level is a freshwater lake (Panama: Gatún Lake, Culebra Cut, three lock flights) is land in that product,
which makes Atlantic–Pacific transit impossible (docs/PANAMA_CANAL_ROUTING_INVESTIGATION.md).

`app/data/inland_waterways.json` (built by scripts/build_inland_waterways.py from OpenStreetMap) holds each canal's
navigation centreline. Here it becomes:
  * a channel polygon (the centreline buffered by `channel_half_width_m` in a local metric projection), which the
    SpatialIndex adds to the water polygons, so snapping, edge checks, exact validation, corridor repair and
    regional refinement all see the canal as water through one mechanism;
  * a passage corridor for the global graph (the centreline simplified within a tolerance that keeps every
    corridor edge inside the channel).
The file's content hash goes into the graph manifest, so editing it invalidates cached graphs.
"""
import hashlib
import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import shapely
from pyproj import CRS, Transformer
from shapely.geometry import LineString
from shapely.ops import transform

logger = logging.getLogger(__name__)

INLAND_WATERWAYS_PATH = Path(__file__).resolve().parent.parent / "data" / "inland_waterways.json"
# Corridor vertices may deviate this far from the OSM centreline (plus <=8 m from rounding to 1e-4°); it must stay
# well inside the channel half-width so every corridor edge lies in the channel polygon.
CORRIDOR_SIMPLIFY_M = 25.0

LonLat = Tuple[float, float]


def _local_crs(lon: float, lat: float) -> CRS:
    return CRS.from_proj4(f"+proj=aeqd +lat_0={lat:.5f} +lon_0={lon:.5f} +datum=WGS84 +units=m +no_defs")


@lru_cache(maxsize=None)
def _load(path: str) -> Optional[Dict[str, Any]]:
    p = Path(path)
    if not p.exists():
        logger.error("Inland waterway file %s is missing: canals that need it (Panama) are unavailable.", p)
        return None
    raw = p.read_bytes()
    data = json.loads(raw)
    if data.get("format") != 1:
        raise ValueError(f"{p}: unsupported inland waterway format {data.get('format')!r}")
    data["_sha256"] = hashlib.sha256(raw).hexdigest()
    return data


def load(path: Path = INLAND_WATERWAYS_PATH) -> Optional[Dict[str, Any]]:
    return _load(str(path))


def content_hash(path: Path = INLAND_WATERWAYS_PATH) -> str:
    data = load(path)
    return data["_sha256"][:16] if data else "absent"


def waterway(key: str, path: Path = INLAND_WATERWAYS_PATH) -> Optional[Dict[str, Any]]:
    data = load(path)
    if not data:
        return None
    return next((w for w in data["waterways"] if w["key"] == key), None)


def _projectors(ww: Dict[str, Any]):
    line = ww["centreline"]
    lon0 = sum(p[0] for p in line) / len(line)
    lat0 = sum(p[1] for p in line) / len(line)
    crs = _local_crs(lon0, lat0)
    fwd = Transformer.from_crs("EPSG:4326", crs, always_xy=True).transform
    inv = Transformer.from_crs(crs, "EPSG:4326", always_xy=True).transform
    return fwd, inv


@lru_cache(maxsize=None)
def _channel_polygons(path: str) -> Tuple[Any, ...]:
    data = _load(path)
    if not data:
        return ()
    polys = []
    for ww in data["waterways"]:
        fwd, inv = _projectors(ww)
        metric = transform(fwd, LineString(ww["centreline"]))
        channel = transform(inv, metric.buffer(ww["channel_half_width_m"], cap_style="round", join_style="round"))
        if not channel.is_valid:
            channel = shapely.make_valid(channel)
        polys.append(channel)
    return tuple(polys)


def channel_polygons(path: Path = INLAND_WATERWAYS_PATH) -> List[Any]:
    """Water polygons to add to the coastline water polygons (one per waterway)."""
    return list(_channel_polygons(str(path)))


def corridor(key: str, path: Path = INLAND_WATERWAYS_PATH) -> List[LonLat]:
    """Passage corridor for the graph: the centreline simplified to CORRIDOR_SIMPLIFY_M, plus any offshore
    approach waypoint. Empty if the waterway is not available."""
    ww = waterway(key, path)
    if not ww:
        return []
    fwd, inv = _projectors(ww)
    simple = transform(inv, transform(fwd, LineString(ww["centreline"])).simplify(CORRIDOR_SIMPLIFY_M))
    pts = [(round(x, 4), round(y, 4)) for x, y in simple.coords]
    off = ww.get("approach", {}).get("caribbean_offshore")
    if off:
        pts.append((round(off["point"][0], 4), round(off["point"][1], 4)))
    out: List[LonLat] = []
    for p in pts:
        if not out or out[-1] != p:
            out.append(p)
    return out


def locks(key: str, path: Path = INLAND_WATERWAYS_PATH) -> Dict[str, LonLat]:
    ww = waterway(key, path)
    return {k: (v[0], v[1]) for k, v in (ww or {}).get("locks", {}).items()}
