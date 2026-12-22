"""Measure VoyageIQ cold start, memory and route latency on the real dataset.

Usage:
    python -m scripts.benchmark                      # default scenario set, refinement level 1
    python -m scripts.benchmark --levels 1 2 3       # also time higher refinement levels
    python -m scripts.benchmark --json out.json      # machine-readable results

Numbers are measured in-process (no HTTP); response size is the JSON body the API would return.
RSS is read from /proc/self/status (Linux), so no extra dependency is needed.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def rss_mb() -> float:
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) / 1024.0
    except OSError:
        pass
    return float("nan")


def peak_mb() -> float:
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith("VmHWM:"):
                return int(line.split()[1]) / 1024.0
    except OSError:
        pass
    return float("nan")


SCENARIOS = [
    # (name, origin lon/lat, destination lon/lat)
    ("short: Rotterdam-Hamburg", (4.3, 51.95), (9.85, 53.55)),
    ("short: Dover-Antwerp", (1.34, 51.12), (4.3, 51.28)),
    ("medium: Dubai-Mumbai", (55.05, 25.0), (72.85, 18.95)),
    ("medium: Singapore-Hong Kong", (103.85, 1.25), (114.15, 22.3)),
    ("canal: Port Said-Suez", (32.31, 31.26), (32.55, 29.92)),
    ("long: Mumbai-Alexandria (Suez)", (72.85, 18.95), (29.9, 31.2)),
    ("long: Shanghai-Rotterdam", (121.9, 30.6), (4.3, 51.95)),
    ("long: New York-Piraeus", (-74.05, 40.65), (23.63, 37.94)),
    ("transpacific: Los Angeles-Tokyo", (-118.25, 33.74), (139.68, 35.4)),
    ("very long: Sydney-Rotterdam", (151.25, -33.85), (4.3, 51.95)),
    ("panama (unsupported): Balboa-Colon", (-79.52, 8.9), (-79.92, 9.35)),
    ("inland (invalid): central Sahara", (10.0, 23.0), (4.3, 51.95)),
]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--levels", type=int, nargs="+", default=[1])
    ap.add_argument("--alternatives", type=int, default=3)
    ap.add_argument("--only", default=None, help="substring filter on scenario names")
    ap.add_argument("--json", default=None, help="write results to this file")
    ap.add_argument("--no-connectors", action="store_true", help="do not load precomputed port connectors")
    ap.add_argument("--budget", type=float, default=None,
                    help="override the compute budget in seconds (0 = unlimited)")
    args = ap.parse_args()

    out = {"host": {"python": platform.python_version(), "machine": platform.machine(),
                    "cpus": os.cpu_count()}, "startup": {}, "routes": []}
    t_all = time.perf_counter()
    base = rss_mb()
    from app.geo.data_loader import data_loader
    from app.geo.spatial_index import spatial_index
    from app.routing.global_graph import global_graph
    from app.routing.engine import route_engine
    from app.core.concurrency import BudgetExceeded
    if args.budget is not None:
        route_engine.budget_s = args.budget
    out["startup"]["imports_s"] = round(time.perf_counter() - t_all, 2)
    out["startup"]["rss_after_imports_mb"] = round(rss_mb())

    t = time.perf_counter()
    data_loader.load()
    out["startup"]["load_polygons_s"] = round(time.perf_counter() - t, 2)
    out["startup"]["rss_after_polygons_mb"] = round(rss_mb())
    t = time.perf_counter()
    spatial_index.initialize()
    out["startup"]["build_index_s"] = round(time.perf_counter() - t, 2)
    out["startup"]["rss_after_index_mb"] = round(rss_mb())
    t = time.perf_counter()
    global_graph.load_or_build()
    out["startup"]["load_graph_s"] = round(time.perf_counter() - t, 2)
    from app.core.config import settings
    if settings.port_connectors_path.exists() and not args.no_connectors:   # as the server does at startup
        n = route_engine.import_connectors(json.loads(settings.port_connectors_path.read_text()))
        out["startup"]["port_connectors"] = n
    out["startup"]["total_s"] = round(time.perf_counter() - t_all, 2)
    out["startup"]["rss_ready_mb"] = round(rss_mb())
    out["startup"]["rss_baseline_mb"] = round(base)
    print(json.dumps(out["startup"], indent=2), flush=True)

    for level in args.levels:
        for name, o, d in SCENARIOS:
            if args.only and args.only not in name:
                continue
            for attempt in ("first", "repeat"):
                t = time.perf_counter()
                try:
                    res = route_engine.generate_candidates(o, d, refinement_level=level,
                                                           max_alternatives=args.alternatives)
                except BudgetExceeded as e:
                    res = {"status": "timeout", "reason_code": f"ROUTE_TIMEOUT ({e.stage})", "candidates": []}
                dt = time.perf_counter() - t
                body = json.dumps(res, default=str)
                c0 = res["candidates"][0] if res.get("candidates") else None
                row = {"scenario": name, "level": level, "attempt": attempt, "seconds": round(dt, 2),
                       "status": res["status"], "reason_code": res.get("reason_code"),
                       "candidates": len(res.get("candidates", [])),
                       "distance_km": c0["distance_km"] if c0 else None,
                       "points": len(c0["coordinates"]) if c0 else 0,
                       "response_kb": round(len(body) / 1024, 1), "rss_mb": round(rss_mb())}
                out["routes"].append(row)
                print(json.dumps(row), flush=True)
    out["peak_rss_mb"] = round(peak_mb())
    print(f"peak RSS: {out['peak_rss_mb']} MB", flush=True)
    if args.json:
        Path(args.json).write_text(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
