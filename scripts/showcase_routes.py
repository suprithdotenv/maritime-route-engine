"""Regenerate frontend/src/data/showcase-routes.json: real routes for the landing-page globe.

Calls a running VoyageIQ API (default http://localhost:8080) for a few catalogue port pairs and stores the
shortest candidate, simplified for display (Douglas-Peucker, 0.01 degrees). Nothing here is invented: if a
route fails, the script fails.

    python scripts/showcase_routes.py [--api http://localhost:8080]
"""
import argparse
import datetime
import json
import math
import time
import urllib.error
import urllib.request
from pathlib import Path

PAIRS = [("shanghai-yangshan", "rotterdam"), ("new-york-new-jersey", "piraeus-athens"),
         ("los-angeles-long-beach", "tokyo-yokohama"), ("singapore", "dubai-jebel-ali"),
         ("santos", "cape-town"), ("sydney-port-jackson", "singapore")]
OUT = Path(__file__).resolve().parents[1] / "frontend" / "src" / "data" / "showcase-routes.json"


def simplify(pts, tol):
    if len(pts) < 3:
        return pts

    def dist(p, a, b):
        (ax, ay), (bx, by), (px, py) = a, b, p
        dx, dy = bx - ax, by - ay
        if dx == dy == 0:
            return math.hypot(px - ax, py - ay)
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - ax - t * dx, py - ay - t * dy)

    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        best, bi = 0.0, None
        for k in range(i + 1, j):
            v = dist(pts[k], pts[i], pts[j])
            if v > best:
                best, bi = v, k
        if bi is not None and best > tol:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://localhost:8080")
    api = ap.parse_args().api.rstrip("/")
    ports = {i: json.load(urllib.request.urlopen(f"{api}/api/v1/ports/{i}")) for pair in PAIRS for i in pair}
    routes = []
    for o, d in PAIRS:
        body = {"origin": {"lon": ports[o]["lon"], "lat": ports[o]["lat"]},
                "destination": {"lon": ports[d]["lon"], "lat": ports[d]["lat"]}, "max_alternatives": 1, "persist": False}
        req = urllib.request.Request(f"{api}/api/v1/routes/candidates", data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json"})
        for _ in range(10):
            try:
                res = json.load(urllib.request.urlopen(req, timeout=200))
                break
            except urllib.error.HTTPError as e:   # the API's per-client compute quota: wait as told
                if e.code not in (429, 503):
                    raise
                wait = min(int(e.headers.get("Retry-After") or 30), 600)
                print(f"  {e.code}, retrying in {wait} s")
                time.sleep(wait)
        else:
            raise SystemExit("gave up after repeated 429/503")
        if res["status"] != "ok":
            raise SystemExit(f"{o} -> {d}: {res['status']} {res.get('reason_code')}")
        c = res["candidates"][0]
        pts = simplify([tuple(p) for p in c["coordinates"]], 0.01)
        routes.append({"from": ports[o]["name"], "to": ports[d]["name"], "distance_nm": round(c["distance_nm"]),
                       "passages": [p["name"] for p in c["traversed_passages"]],
                       "coordinates": [[round(x, 3), round(y, 3)] for x, y in pts]})
        print(f"{o} -> {d}: {c['distance_nm']:.0f} nm, {len(c['coordinates'])} -> {len(pts)} points")
        time.sleep(1)
    OUT.write_text(json.dumps({"note": "Real routes computed by the VoyageIQ engine (shortest candidate, "
                                       "refinement level 1), simplified for display.",
                               "generated": datetime.date.today().isoformat(), "routes": routes},
                              separators=(",", ":")))
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
