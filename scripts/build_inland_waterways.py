"""Build app/data/inland_waterways.json: navigable inland channels missing from the coastline water polygons.

Why this exists (docs/PANAMA_CANAL_ROUTING_INVESTIGATION.md): the routing water geometry is the OSM *coastline*
water-polygon product, which only contains sea-level salt water. The Panama Canal's summit level (Gatún Lake,
Culebra Cut, the lock chambers) is fresh water mapped as `natural=water` / `waterway=canal`, not coastline, so in
the routing data the isthmus is solid land and no Atlantic–Pacific connection can exist. This script extracts the
canal's navigation centreline from OpenStreetMap so the engine can treat a buffered channel around it as water.

Input: an Overpass API JSON response (kept under data/sources/, which is not committed). Fetch it with
    python -m scripts.build_inland_waterways --fetch
or pass a saved response with --overpass-json PATH. Nothing here is hand-drawn: every centreline vertex is an OSM
node of a `waterway=canal` way, and the two seaward end points are vertices of OSM `seamark:type=recommended_track`
ways. The only non-OSM point is one open-water approach waypoint in the Caribbean (see CARIBBEAN_APPROACH).

Output: app/data/inland_waterways.json (small, committed) with the centreline, the OSM way ids it came from, lock
positions and provenance. Changing that file changes the graph manifest, so stale graph caches are rebuilt.
"""
import argparse
import hashlib
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import networkx as nx

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "sources" / "panama_canal_overpass.json"
OUT = ROOT / "app" / "data" / "inland_waterways.json"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
BBOX = (8.85, -80.0, 9.42, -79.45)  # south, west, north, east (Overpass order)
QUERY = f"""[out:json][timeout:150];
(
  way["waterway"~"canal|fairway|river"]({BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]});
  way["seamark:type"~"fairway|recommended_track|navigation_line"]({BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]});
  way["lock"="yes"]({BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]});
  relation["waterway"]({BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]});
);
out tags geom;"""

# Canal ways that are not part of the present ship channel.
EXCLUDED_NAMES = {"Antiguo Canal Francés", "Banana Cut"}
# Seaward ends: vertices of OSM recommended-track ways (the marked approach channels).
PACIFIC_TRACK = (830303040, (-79.5216, 8.8885))      # Balboa approach channel, Bay of Panama
CARIBBEAN_TRACK = (1445268878, (-79.9188, 9.4035))   # Limón Bay channel at the Colón breakwater entrance
# One open-water waypoint ~22 km off the breakwaters so the corridor can see ocean graph nodes on both sides of
# Limón Bay (from the breakwater itself, Punta Manzanillo hides the lattice node to the east). It is an approach
# waypoint like the open-water points of every other passage corridor, not canal geometry; the build verifies
# that it and the segment to it lie in the sea polygons.
CARIBBEAN_APPROACH = (-79.90, 9.60)
# Vessels transit the lock chambers, so where OSM maps a chamber lane in parallel with the main canal way the
# centreline follows the chamber lane. Expressed as a weight factor for lock-tagged edges during path extraction;
# it only chooses between parallel lanes (the result is ~0.3 km longer than the absolute shortest line).
LOCK_LANE_PREFERENCE = 0.5
CHANNEL_HALF_WIDTH_M = 100.0


def km(a, b):
    lat = math.radians((a[1] + b[1]) / 2)
    return math.hypot((a[0] - b[0]) * 111.32 * math.cos(lat), (a[1] - b[1]) * 110.574)


def fetch(dest: Path) -> None:
    data = urllib.parse.urlencode({"data": QUERY}).encode()
    req = urllib.request.Request(OVERPASS_URL, data=data, headers={"User-Agent": "voyageiq-inland-waterways/1.0"})
    with urllib.request.urlopen(req, timeout=200) as r:
        body = r.read()
    json.loads(body)  # fail loudly on an HTML error page (Overpass returns those when busy)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(body)
    print(f"Saved Overpass response to {dest} ({len(body) / 1e3:.0f} kB)")


def build(raw: dict) -> dict:
    ways = [e for e in raw["elements"] if e["type"] == "way"]
    canal = [e for e in ways if e.get("tags", {}).get("waterway") == "canal"
             and e["tags"].get("name") not in EXCLUDED_NAMES and e["tags"].get("tunnel") != "yes"]
    G = nx.Graph()
    for e in canal:
        pts = [(round(p["lon"], 7), round(p["lat"], 7)) for p in e["geometry"]]
        lock = e["tags"].get("lock") == "yes"
        for a, b in zip(pts, pts[1:]):
            d = km(a, b)
            G.add_edge(a, b, km=d, pref=d * (LOCK_LANE_PREFERENCE if lock else 1.0), way=e["id"],
                       lock=e["tags"].get("lock_name") if lock else None)
    main = G.subgraph(max(nx.connected_components(G), key=len))
    start = min(main.nodes, key=lambda n: km(n, PACIFIC_TRACK[1]))
    end = min(main.nodes, key=lambda n: km(n, CARIBBEAN_TRACK[1]))
    path = nx.shortest_path(main, start, end, weight="pref")
    canal_km = sum(main.edges[a, b]["km"] for a, b in zip(path, path[1:]))

    way_ids, locks = [], {}
    for a, b in zip(path, path[1:]):
        d = main.edges[a, b]
        if not way_ids or way_ids[-1] != d["way"]:
            way_ids.append(d["way"])
        if d["lock"]:
            locks.setdefault(d["lock"], []).extend([a, b])
    lock_pos = {name: [round(sum(p[0] for p in pts) / len(pts), 5), round(sum(p[1] for p in pts) / len(pts), 5)]
                for name, pts in locks.items()}

    track_ids = {e["id"] for e in ways if e.get("tags", {}).get("seamark:type") == "recommended_track"}
    for wid, _ in (PACIFIC_TRACK, CARIBBEAN_TRACK):
        if wid not in track_ids:
            raise SystemExit(f"OSM way {wid} (recommended track) is missing from the Overpass response.")
    centreline = [list(PACIFIC_TRACK[1])] + [[p[0], p[1]] for p in path] + [list(CARIBBEAN_TRACK[1])]
    return {
        "key": "panama_canal",
        "name": "Panama Canal",
        "channel_half_width_m": CHANNEL_HALF_WIDTH_M,
        "centreline": centreline,
        "approach": {
            "pacific": {"point": list(PACIFIC_TRACK[1]), "source": f"OSM way {PACIFIC_TRACK[0]} (seamark recommended_track)"},
            "caribbean": {"point": list(CARIBBEAN_TRACK[1]), "source": f"OSM way {CARIBBEAN_TRACK[0]} (seamark recommended_track)"},
            "caribbean_offshore": {"point": list(CARIBBEAN_APPROACH),
                                   "source": "open-water approach waypoint (not OSM); verified to lie in sea polygons"},
        },
        "locks": lock_pos,
        "osm_canal_ways": way_ids,
        "canal_centreline_km": round(canal_km, 2),
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--fetch", action="store_true", help=f"download a fresh Overpass extract to {RAW}")
    ap.add_argument("--overpass-json", type=Path, default=RAW)
    args = ap.parse_args(argv)
    if args.fetch:
        fetch(args.overpass_json)
    raw_bytes = args.overpass_json.read_bytes()
    raw = json.loads(raw_bytes)
    ww = build(raw)
    out = {
        "format": 1,
        "generated_by": "scripts/build_inland_waterways.py",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": {
            "name": "OpenStreetMap via Overpass API",
            "license": "ODbL 1.0",
            "attribution": "© OpenStreetMap contributors",
            "osm_base_timestamp": raw.get("osm3s", {}).get("timestamp_osm_base"),
            "extract_sha256": hashlib.sha256(raw_bytes).hexdigest(),
            "bbox_s_w_n_e": list(BBOX),
        },
        "waterways": [ww],
    }
    OUT.write_text(json.dumps(out, indent=1) + "\n")
    print(f"Wrote {OUT}: {len(ww['centreline'])} centreline vertices, canal {ww['canal_centreline_km']} km, "
          f"locks {sorted(ww['locks'])}, {len(ww['osm_canal_ways'])} OSM ways")
    return 0


if __name__ == "__main__":
    sys.exit(main())
