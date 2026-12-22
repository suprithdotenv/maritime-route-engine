"""Write docs/PORT_DATA_VALIDATION.md from the catalogue build's evidence file.

Run after scripts/build_port_catalogue.py, which writes data/port_validation.json (gitignored):

    python scripts/port_validation_report.py

Statuses (a name match alone never produces VERIFIED):

- VERIFIED    position checked by eye on Esri World Imagery, identity tied to a Wikidata port entity, and the port's
              image reviewed (kept only if it shows the port).
- PARTIAL     two independent sources agree: a Wikidata port entity with a matching name within 10 km (Wikidata
              items that only copy the WPI coordinate do not count) or a UN/LOCODE location with a matching name.
- UNVERIFIED  World Port Index only: no independent source confirms the position.
- FAILED      sources conflict: a Wikidata port entity with a matching name lies 10-30 km from the WPI position,
              so the position is not trusted until checked by hand.
"""
from __future__ import annotations

import collections
import json
import math
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "data" / "port_validation.json"
CATALOGUE = ROOT / "app" / "data" / "ports.json"
OUT = ROOT / "docs" / "PORT_DATA_VALIDATION.md"
OLD_SEED_COMMIT = "7e4f2b6"  # last commit with the 25-port hand-written seed catalogue

INDIA_REQUIRED = [
    "mumbai-port", "jawaharlal-nehru-port-jnpa", "chennai-port", "visakhapatnam-port", "cochin-port", "paradip-port",
    "deendayal-port-kandla", "new-mangalore-port", "v-o-chidambaranar-port-tuticorin",
]


def km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp, dl = p2 - p1, math.radians(b_lon - a_lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def status(e: dict) -> str:
    if e.get("satellite_check") and e.get("wikidata") and e.get("image_review"):
        return "VERIFIED"
    if e["coord_status"] == "corroborated":
        return "PARTIAL"
    if e["coord_status"] == "disputed":
        return "FAILED"
    return "UNVERIFIED"


def evidence(e: dict) -> str:
    bits = []
    if e.get("satellite_check"):
        bits.append("satellite-checked" + (" (moved)" if e.get("override") and "moved" in (e["satellite_check"] or "") else ""))
    if e["coord_status"] == "corroborated":
        how = []
        if e.get("wikidata_km") is not None and not e.get("wikidata_mirror_only"):
            how.append(f"Wikidata {e['wikidata']} {e['wikidata_km']} km")
        if e.get("locode_match"):
            how.append("UN/LOCODE")
        bits.append("corroborated: " + ", ".join(how) if how else "corroborated")
    elif e["coord_status"] == "disputed" and e.get("conflict"):
        c = e["conflict"]
        bits.append(f"conflict: {c['qid']} “{c['label']}” {c['km']} km away")
    else:
        bits.append("WPI only" + (" (Wikidata copies WPI coordinate)" if e.get("wikidata_mirror_only") else ""))
    if e.get("image_review"):
        bits.append("image reviewed" if e.get("has_image") else "image reviewed and removed (not the port)")
    elif e.get("has_image"):
        bits.append("image unreviewed")
    return "; ".join(bits)


def cell(s: str) -> str:
    return s.replace("|", "\\|")


def old_seed_audit(catalogue: dict) -> list[str]:
    try:
        raw = subprocess.run(["git", "show", f"{OLD_SEED_COMMIT}:app/data/ports.json"], cwd=ROOT, capture_output=True,
                             text=True, check=True).stdout
    except (subprocess.CalledProcessError, FileNotFoundError):
        return ["_Old seed catalogue not available in this checkout (git history needed)._"]
    old = json.loads(raw)
    old = old["ports"] if isinstance(old, dict) else old
    by_alias = {a: p for p in catalogue for a in (p.get("aliases") or [])}
    rows = ["| Old seed id | Old name | Now | Position moved | Finding |", "|---|---|---|---:|---|"]
    for o in old:
        new = by_alias.get(o["id"])
        if not new:
            rows.append(f"| `{o['id']}` | {cell(o['name'])} | (none) | | FAILED: no WPI port matches |")
            continue
        d = km(o["lat"], o["lon"], new["lat"], new["lon"])
        finding = "rounded city-level coordinate replaced by the WPI harbour position" if d >= 1 else "position consistent"
        if d > 15:
            finding = f"different location: the old point is {d:.0f} km from the port it now resolves to"
        if o["id"] == "shanghai-yangshan":
            finding = ("FAILED: the WPI has no Yangshan deep-water port entry, so the old id now resolves to the "
                       "Shanghai (Huangpu) harbour 78 km away; Yangshan is not in the catalogue")
        if o["id"] == "tokyo-yokohama":
            finding = "merged two ports under one name; now resolves to Yokohama only (Tokyo is a separate WPI entry)"
        if o["id"] == "mumbai-jnpt":
            finding = ("FAILED: merged two different ports (Mumbai Port and JNPA, ~11 km apart across the harbour); "
                       "now two separate entries")
        rows.append(f"| `{o['id']}` | {cell(o['name'])} | `{new['id']}` {cell(new['name'])} | {d:.1f} km | {finding} |")
    return rows


def main() -> None:
    ev = json.loads(EVIDENCE.read_text())
    cat = json.loads(CATALOGUE.read_text())
    ports = cat["ports"] if isinstance(cat, dict) else cat
    version = cat.get("catalogue_version", "?") if isinstance(cat, dict) else "?"
    by_id = {p["id"]: p for p in ports}
    for e in ev:
        e["status"] = status(e)
    counts = collections.Counter(e["status"] for e in ev)
    ev_by_id = {e["id"]: e for e in ev}

    out: list[str] = []
    w = out.append
    w("# Port data validation\n")
    w(f"Generated by `scripts/port_validation_report.py` from the build evidence of catalogue `{version}` "
      f"({len(ev):,} ports). Do not edit by hand: change the build or `scripts/port_overrides.json` and regenerate.\n")
    w("## Statuses\n")
    w("| Status | Meaning | Ports |\n|---|---|---:|")
    meaning = {
        "VERIFIED": "Position checked by eye on Esri World Imagery, identity tied to a Wikidata port entity, image reviewed (kept only if it shows the port)",
        "PARTIAL": "Two independent sources agree: Wikidata port entity with matching name within 10 km (copies of the WPI coordinate excluded), or UN/LOCODE match",
        "UNVERIFIED": "World Port Index only; nothing independent confirms the position",
        "FAILED": "Sources conflict: a matching Wikidata port lies 10–30 km from the WPI position; not trusted until checked by hand",
    }
    for s in ("VERIFIED", "PARTIAL", "UNVERIFIED", "FAILED"):
        w(f"| **{s}** | {meaning[s]} | {counts.get(s, 0):,} |")
    w("")
    w("A name match alone never yields VERIFIED. **Street-level imagery has not been checked for any port**: the "
      "Mapillary viewer only runs when `VITE_MAPILLARY_TOKEN` is set, and no token was configured when this report was "
      "generated. VERIFIED therefore covers position, identity and photographs, not street-level coverage.\n")
    w("## Sources\n")
    w("- **NGA World Port Index** (Pub. 150, public domain), 3,807 ports: names, positions, harbour size and type, "
      "facilities, UN/LOCODE. Downloaded from the datahub.io mirror because msi.nga.mil returned HTTP 503.")
    w("- **Wikidata** (CC0): items of class port, harbour, seaport, container terminal, deep-water port, naval base, "
      "fishing port and inland port, with coordinates, P18 image, Commons category and official website.")
    w("- **Esri World Imagery**: visual position checks only; no imagery is stored.")
    w("- **Wikimedia Commons**: photographs are taken only from a port's own Wikidata image and Commons category, "
      "never from a radius search around the coordinate.\n")
    w("Railway stations, airports, cities and other places named “port” are not in the catalogue: every row is a WPI "
      "harbour, and Wikidata items are matched only from port classes.\n")

    w("## Required Indian ports\n")
    w("| Port | Status | Position | Evidence | Check |\n|---|---|---|---|---|")
    for pid in INDIA_REQUIRED:
        e, p = ev_by_id.get(pid), by_id.get(pid)
        if not e or not p:
            w(f"| `{pid}` | MISSING | | | |")
            continue
        w(f"| {cell(p['name'])} | **{e['status']}** | {p['lat']:.4f}, {p['lon']:.4f} | {cell(evidence(e))} | "
          f"{cell(e.get('satellite_check') or '')} {('Image: ' + cell(e['image_review'])) if e.get('image_review') else ''} |")
    w("")

    w("## Root cause of the wrong Mumbai imagery\n")
    w("The previous 25-port seed catalogue had one entry, `mumbai-jnpt` “Mumbai (JNPT)”, at 18.95, 72.85: a "
      "rounded point near Mumbai's old docks, although JNPA is a separate port about 11 km east across the harbour. "
      "The port viewer then showed every Wikimedia Commons photo within a 10 km radius of that point, which picked up "
      "Chhatrapati Shivaji Maharaj Terminus (a railway station about 1 km from the docks) and other city landmarks. "
      "Fix: Mumbai Port and JNPA are now separate WPI entries with positions checked on imagery, Mumbai Port's "
      "Wikidata image (the 1873 Port Trust emblem) is suppressed, and photos come only from the port's own Wikidata "
      "image and Commons category. Without one, the panel says so and shows a labelled satellite view.\n")

    w("## Audit of the previous seed catalogue\n")
    w(f"Compared against `{OLD_SEED_COMMIT}:app/data/ports.json`. Old ids still resolve through aliases.\n")
    out.extend(old_seed_audit(ports))
    w("")

    w("## Every port\n")
    w("Sorted by country, then name. *Evidence* lists how the position was confirmed.\n")
    for country in sorted({e["country"] for e in ev}):
        rows = sorted((e for e in ev if e["country"] == country), key=lambda e: e["name"])
        c = collections.Counter(e["status"] for e in rows)
        w(f"### {country}\n")
        w(" · ".join(f"{s} {c[s]}" for s in ("VERIFIED", "PARTIAL", "UNVERIFIED", "FAILED") if c[s]) + "\n")
        w("| Port | id | Status | Lat, lon | Evidence |\n|---|---|---|---|---|")
        for e in rows:
            p = by_id.get(e["id"], e)
            w(f"| {cell(p['name'])} | `{e['id']}` | {e['status']} | {p['lat']:.4f}, {p['lon']:.4f} | {cell(evidence(e))} |")
        w("")
    OUT.write_text("\n".join(out) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))


if __name__ == "__main__":
    main()
