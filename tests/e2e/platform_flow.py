"""End-to-end check of a running stack: account → vessel → voyage → plan → select → start → monitor → complete.

    python tests/e2e/platform_flow.py http://localhost:8080 [--expect-weather]

Standard library only. Creates one throwaway account per run. Exits non-zero if any check fails.
"""
import argparse
import json
import secrets
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

ap = argparse.ArgumentParser()
ap.add_argument("base")
ap.add_argument("--expect-weather", action="store_true", help="fail unless live weather reached the plan")
args = ap.parse_args()
API = args.base.rstrip("/") + "/api/platform/v1"
failures = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail != "" else ""), flush=True)
    if not ok:
        failures.append(name)


def call(method, path, body=None, token=None, timeout=180):
    req = urllib.request.Request(API + path, None if body is None else json.dumps(body).encode(), method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw[:200].decode(errors="replace")}


def account():
    code, r = call("POST", "/auth/register", {"email": f"e2e-{secrets.token_hex(6)}@example.com",
                                              "password": secrets.token_urlsafe(18), "displayName": "E2E"})
    check("register", code == 201, code)
    return r["accessToken"]


a, b = account(), account()
code, _ = call("GET", "/voyages")
check("anonymous request is rejected", code == 401, code)

code, vessel = call("POST", "/vessels", {
    "name": "E2E Bulker", "vesselType": "bulk_carrier", "dwtT": 82000, "lengthM": 229, "beamM": 32.3,
    "designDraftM": 14.4, "serviceSpeedKn": 14, "refSpeedKn": 14, "refConsumptionTpd": 33, "fuelType": "VLSFO",
    "dailyOperatingCostUsd": 7000}, a)
check("create vessel", code == 201, code)
dep = (datetime.now(timezone.utc) + timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M:%SZ")
code, v = call("POST", "/voyages", {
    "name": "E2E Mumbai-Alexandria", "vesselId": vessel["id"], "departureTime": dep, "fuelPriceUsdPerT": 600,
    "origin": {"name": "Mumbai", "lon": 72.85, "lat": 18.95},
    "destination": {"name": "Alexandria", "lon": 29.9, "lat": 31.2}}, a)
check("create voyage", code == 201 and v["status"] == "DRAFT", code)
V = f"/voyages/{v['id']}"
code, _ = call("GET", V, token=b)
check("another account cannot see the voyage", code == 404, code)
code, _ = call("POST", V + "/start", {}, a)
check("cannot start without a selected route", code == 409, code)

t = time.time()
code, p = call("POST", V + "/plan", {}, a)
check("plan", code == 200, f"{code}, {time.time() - t:.1f} s")
if code != 200:
    sys.exit(json.dumps(p)[:600])
cands = p["candidates"]
for c in cands:
    print("    ", c["rank"], c["label"], f"{c['distanceNm']:.0f} nm", f"{c['durationHours'] / 24:.1f} d",
          "fuel", c["fuel"], "risk", c["risk"], "weather", c["weather"]["coverage"], "score", c["score"]["total"])
print("    ", json.dumps(p["recommendation"], ensure_ascii=False))
print("    ", [(s["kind"], s["status"], s["coverage"]) for s in p["sources"]])
check("several route options", len(cands) >= 2, len(cands))
check("fully scored: engine and models reached", not p["degraded"] and all(c["risk"] and c["fuel"] for c in cands))
check("models are labelled synthetic and not validated",
      all(m["trainingData"] == "SYNTHETIC" and m["validated"] is False for m in p["models"].values()))
for c in cands:
    seg = sum(s["distanceNm"] for s in c["segments"])
    check(f"segments add up to the route ({c['label']})", abs(seg - c["distanceNm"]) <= 0.01 * c["distanceNm"],
          f"{seg:.0f} vs {c['distanceNm']:.0f} nm")
    parts = sum(k["contribution"] for k in c["score"]["components"])
    check(f"score parts add up ({c['label']})", abs(parts - c["score"]["total"]) < 0.2, f"{parts:.2f}")
    bad = [s["index"] for s in c["segments"] if s["conditions"]["status"] == "UNAVAILABLE"
           and any(x is not None for k, x in s["conditions"].items() if k != "status")]
    check(f"unavailable conditions stay null ({c['label']})", not bad)
check("Red Sea security area found on the Suez route", any(c["security"]["maxLevel"] >= 2 for c in cands))
if args.expect_weather:
    check("live weather reached the plan", any((c["weather"]["coverage"] or 0) > 0 for c in cands))
rec = p["recommendation"]
check("recommendation is explained", bool(rec["headline"] and rec["reasons"]) or rec["candidateId"] is None)

code, r = call("POST", V + "/rescore", {"priorities": {"safety": 0, "fuel": 0, "time": 100, "cost": 0}}, a)
feasible = [c for c in r.get("candidates", []) if c["feasible"]]
check("re-rank for time only picks the fastest feasible route", code == 200 and (
    not feasible or feasible[0]["durationHours"] == min(c["durationHours"] for c in feasible)), code)
pick = r["recommendation"]["candidateId"] or r["candidates"][0]["id"]
sel = {"planId": r["id"], "candidateId": pick, "overrideReason": "E2E run"}
code, _ = call("POST", V + "/select", {**sel, "acknowledgeLimitations": False}, a)
check("selection needs the acknowledgement", code == 400, code)
code, _ = call("POST", V + "/select", {**sel, "acknowledgeLimitations": True}, a)
check("select route", code == 200, code)
code, s = call("POST", V + "/start", {}, a)
check("start voyage", code == 200 and s["status"] == "ACTIVE", code)

line = next(c for c in r["candidates"] if c["id"] == pick)["coordinates"]
lon, lat = line[len(line) // 4]
now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
code, _ = call("POST", V + "/positions", {"lon": lon, "lat": lat, "reportedAt": now, "speedKn": 13.5}, a)
check("report position", code in (200, 201), code)
code, m = call("POST", V + "/monitor", {}, a)
check("re-evaluate the remaining route", code == 200 and 0 < m["remainingNm"] < p["candidates"][0]["distanceNm"] * 4,
      m.get("remainingNm"))
code, m = call("GET", V + "/monitoring", token=a)
check("monitoring history", code == 200 and len(m["snapshots"]) >= 1 and len(m["positions"]) == 1, code)
code, d = call("GET", "/dashboard", token=a)
check("dashboard shows the active voyage", code == 200 and d["counts"]["active"] == 1, code)
code, c = call("POST", V + "/complete", {"actualFuelT": 400}, a)
check("complete voyage", code == 200 and c["status"] == "COMPLETED", code)
code, st = call("GET", "/system/status", token=a)
print("    ", [(s["name"], s["state"]) for s in st["services"]] if code == 200 else st)
check("every connected service is up", code == 200 and not [s for s in st["services"] if s["state"] in ("DOWN", "DEGRADED")])
print(f"\n{len(failures)} failed" if failures else "\nall checks passed")
sys.exit(bool(failures))
