"""Security reference areas: a small curated, approximate, dated set. Not a live threat feed."""
import json
from pathlib import Path

from shapely.geometry import LineString, shape

from .common import parse, source
from .geometry import distance_nm, split_antimeridian

_DATA = json.loads((Path(__file__).parent / "data" / "security_areas.json").read_text(encoding="utf-8"))
REVIEWED_AT = _DATA["reviewedAt"]
AREAS = [{**a, "publishedAt": None, "reviewedAt": REVIEWED_AT, "status": "HISTORICAL", "approximate": True}
         for a in _DATA["areas"]]
_SHAPES = [(a, shape(a["geometry"])) for a in AREAS]
NO_FEED = "No live security feed is connected."


def data_source() -> dict:
    return source("SECURITY", "VoyageIQ reference areas", "HISTORICAL", parse(REVIEWED_AT), None,
                  "UKMTO, JMIC, IMB, ReCAAP and Joint War Committee public information",
                  "Curated, approximate areas with this platform's own levels. Not a live threat feed.")


def crossings(lines: list[list[list[float]]]) -> list[dict]:
    """Every area a line touches, with the length inside it: {line, id, name, level, distanceNm}."""
    out = []
    for i, line in enumerate(lines):
        parts = [LineString(p) for p in split_antimeridian(line) if len(p) > 1]
        for area, polygon in _SHAPES:
            inside = 0.0
            hit = False
            for part in parts:
                if not part.intersects(polygon):
                    continue
                hit = True
                cut = part.intersection(polygon)
                for g in getattr(cut, "geoms", [cut]):
                    if g.geom_type == "LineString":
                        c = list(g.coords)
                        inside += sum(distance_nm(a, b) for a, b in zip(c, c[1:]))
            if hit:
                out.append({"line": i, "id": area["id"], "name": area["name"], "level": area["level"],
                            "distanceNm": inside})
    return out
