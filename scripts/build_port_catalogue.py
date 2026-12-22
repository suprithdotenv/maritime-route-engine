"""Build app/data/ports.json from the NGA World Port Index (Pub. 150) cross-checked against Wikidata.

Inputs (not committed; see docs/PORT_DATA_VALIDATION.md for where they come from):
  data/wpi/wpi.csv           World Port Index CSV (US Government work, public domain)
  data/wikidata/Q*.json      SPARQL results: items that are an instance of port / harbor / seaport / container
                             terminal / deep water port / naval base / fishing port, with coordinates (CC0)
  scripts/port_overrides.json  hand-verified positions for ports inspected on satellite imagery

Output:
  app/data/ports.json        the catalogue served by GET /api/v1/ports
  data/port_validation.json  per-port validation evidence, input to scripts/port_validation_report.py

The WPI is the authoritative list (it only contains maritime ports: no railway stations, no city centres). Wikidata
is used as an independent second source: a WPI port is "corroborated" when a Wikidata port-type item with a matching
name or UN/LOCODE lies within 10 km. Its photo (P18), Commons category (P373) and website (P856) are attached only
in that case, so imagery is tied to the port entity rather than to whatever is geographically nearby.
"""
import csv
import glob
import json
import math
import re
import sys
import unicodedata
from collections import defaultdict
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WPI = ROOT / "data" / "wpi" / "wpi.csv"
WD_GLOB = str(ROOT / "data" / "wikidata" / "Q*.json")
OVERRIDES = ROOT / "scripts" / "port_overrides.json"
OUT = ROOT / "app" / "data" / "ports.json"
EVIDENCE = ROOT / "data" / "port_validation.json"
CATALOGUE_VERSION = "wpi-2026-12-22"

WD_CLASS = {"Q44782": "port", "Q283202": "harbor", "Q15310171": "seaport", "Q492425": "container terminal",
            "Q1449240": "deep water port", "Q1324633": "naval base", "Q1420027": "fishing port", "Q863915": "inland port"}

# The 25-port seed catalogue this replaces: old id -> WPI number, so existing links and scripts keep working.
SEED_ALIASES = {
    "mumbai-jnpt": "48840", "alexandria-harbor": "45165", "singapore": "50000", "rotterdam": "31140",
    "shanghai-yangshan": "59970", "dubai-jebel-ali": "48276", "tokyo-yokohama": "61390", "hamburg": "30780",
    "antwerp": "31250", "hong-kong": "57840", "busan": "60390", "jeddah-islamic-port": "48140",
    "piraeus-athens": "42230", "colombo": "49240", "cape-town": "46770", "port-said-suez-north": "45140",
    "suez-port-suez-south": "48040", "gibraltar-port": "38330", "dover-port": "35710",
    "new-york-new-jersey": "7640", "los-angeles-long-beach": "16080", "santos": "12970",
    "sydney-port-jackson": "53650", "panama-balboa-pacific": "15410", "panama-colon-caribbean": "9865",
}
PANAMA_NOTE = ("Panama Canal transit is not represented in the water dataset (lock system); routes between the two "
               "sides are not supported.")

STOP = {"port", "of", "the", "harbour", "harbor", "bay", "terminal", "de", "del", "la", "le", "el", "and", "puerto",
        "porto", "port", "haven", "hafen", "seaport", "trust", "authority", "international", "islamic", "deep",
        "water", "container"}


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9 ]+", " ", s)


def tokens(s: str) -> set:
    return {t for t in norm(s).split() if t not in STOP and len(t) > 1}


def names_of(row) -> list:
    out = [row["port_name"]]
    out += re.findall(r"\(([^)]+)\)", row["port_name"])
    out.append(re.sub(r"\s*\([^)]*\)", "", row["port_name"]))
    if row["alternate_name"].strip():
        out += [a.strip() for a in re.split(r"[;,/]", row["alternate_name"]) if a.strip()]
    return [n for n in out if n.strip()]


def name_score(wpi_names: list, label: str) -> float:
    lt = tokens(label)
    best = 0.0
    for n in wpi_names:
        nt = tokens(n)
        if nt and lt and (nt <= lt or lt <= nt):
            best = max(best, 1.0)
        best = max(best, SequenceMatcher(None, " ".join(sorted(nt)), " ".join(sorted(lt))).ratio())
    return best


def km(lat1, lon1, lat2, lon2) -> float:
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2)
    return 12742 * math.asin(math.sqrt(a))


def slug(s: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", norm(s))).strip("-")


def load_wikidata():
    items = {}
    for f in glob.glob(WD_GLOB):
        cls = WD_CLASS.get(Path(f).stem)
        if cls is None:
            continue
        for b in json.load(open(f))["results"]["bindings"]:
            qid = b["item"]["value"].rsplit("/", 1)[-1]
            m = re.match(r"Point\(([-0-9.eE]+) ([-0-9.eE]+)\)", b["coord"]["value"])
            if not m:
                continue
            it = items.setdefault(qid, {"qid": qid, "label": b.get("label", {}).get("value", ""), "classes": set(),
                                        "coords": set(), "locodes": set(), "site": None, "image": None,
                                        "commons": None, "cc": None})
            it["classes"].add(cls)
            it["coords"].add((float(m.group(2)), float(m.group(1))))
            if "locode" in b:
                it["locodes"].add(b["locode"]["value"].replace(" ", "").upper())
            for k in ("site", "image", "commons", "cc"):
                if k in b and not it[k]:
                    it[k] = b[k]["value"]
    grid = defaultdict(list)
    for it in items.values():
        for lat, lon in it["coords"]:
            grid[(int(lat // 0.5), int(lon // 0.5))].append((lat, lon, it))
    return items, grid


def nearby(grid, lat, lon, radius_km):
    gy, gx = int(lat // 0.5), int(lon // 0.5)
    seen = {}
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            for ilat, ilon, it in grid.get((gy + dy, gx + dx), ()):
                d = km(lat, lon, ilat, ilon)
                if d <= radius_km and (it["qid"] not in seen or d < seen[it["qid"]][0]):
                    seen[it["qid"]] = (d, it)
    return sorted(seen.values(), key=lambda x: x[0])


EXTRA = ROOT / "data" / "wikidata" / "entities.json"
_extra = None


def extra_entity(qid):
    """Entity details for override QIDs that the class queries did not return (e.g. no coordinate on Wikidata)."""
    global _extra
    if _extra is None:
        _extra = json.loads(EXTRA.read_text())["entities"] if EXTRA.exists() else {}
    e = _extra.get(qid)
    if not e:
        return {"qid": qid, "label": "", "classes": set(), "coords": set(), "locodes": set(), "site": None,
                "image": None, "commons": None, "cc": None}

    def val(p):
        try:
            return e["claims"][p][0]["mainsnak"]["datavalue"]["value"]
        except (KeyError, IndexError):
            return None
    img = val("P18")
    return {"qid": qid, "label": e.get("labels", {}).get("en", {}).get("value", ""), "classes": set(), "coords": set(),
            "locodes": set(), "site": val("P856"), "image": img, "commons": val("P373"), "cc": None}


def category(row, wd_classes) -> str:
    use = row["harbor_use"]
    if use == "Military" or "naval base" in wd_classes:
        return "naval"
    if row["facilities_container"] == "Yes":
        return "container"
    if ("terminal" in row["port_name"].lower()
            and "Yes" in (row["facilities_oil_terminal"], row["facilities_lng_terminal"])):
        return "energy-terminal"
    if use == "Fishing":
        return "fishing"
    if use == "Ferry":
        return "ferry"
    if row["harbor_type"].startswith(("River", "Canal")):
        return "river-port"
    if use == "Cargo" or row["facilities_wharves"] == "Yes" or row["facilities_breakbulk"] == "Yes":
        return "cargo"
    return "seaport"


def commons_file_url(image: str) -> str:
    # P18 values are Special:FilePath URLs; keep the file name so the client can build a sized thumbnail URL.
    from urllib.parse import unquote
    return unquote(image.rsplit("/", 1)[-1]) if image else None


def main():
    if not WPI.exists():
        sys.exit(f"missing {WPI} (World Port Index CSV)")
    items, grid = load_wikidata()
    overrides = json.loads(OVERRIDES.read_text()) if OVERRIDES.exists() else {}
    rows = list(csv.DictReader(open(WPI, encoding="utf-8")))
    alias_by_wpi = defaultdict(list)
    for old, num in SEED_ALIASES.items():
        alias_by_wpi[num].append(old)

    size_rank = {"Large": 0, "Medium": 1, "Small": 2, "Very Small": 3, "": 4}
    rows.sort(key=lambda r: (size_rank.get(r["harbor_size"], 4), r["port_name"]))
    ports, evidence, used_ids = [], [], set()
    claimed = defaultdict(list)  # qid -> wpi numbers matched to it (duplicate detection)
    for r in rows:
        try:
            lat, lon = float(r["latitude"]), float(r["longitude"])
        except ValueError:
            continue
        locode = r["unlocode"].replace(" ", "").upper()
        wnames = names_of(r)
        best, conflict = None, None
        mirrored, mirror_item = False, None
        for d, it in nearby(grid, lat, lon, 30):
            ns = name_score(wnames, it["label"]) if it["label"] else 0.0
            lc = bool(locode) and locode in it["locodes"]
            if d < 0.05:
                # Same coordinates to ~50 m: a Wikidata item imported from the WPI itself, not an independent source.
                if ns >= 0.85 and not mirrored:
                    mirrored, mirror_item = True, it
                continue
            # UN/LOCODEs identify a locality, so a code match still needs some agreement on the name.
            if (lc and ns >= 0.5 and d <= 30) or (ns >= 0.85 and d <= 10):
                if best is None or (lc, ns, -d) > (best[2], best[1], -best[0]):
                    best = (d, ns, lc, it)
            elif ns >= 0.85 and conflict is None:
                conflict = (d, it)
        o = overrides.get(r["wpi_number"])
        wd = best[3] if best else None
        if o and o.get("wikidata"):
            wd = items.get(o["wikidata"]) or extra_entity(o["wikidata"])
        elif wd is None and mirror_item is not None:
            # The entity is right (name matches) even though its coordinates were copied from the WPI.
            wd = mirror_item
        country = r["country"].strip()
        iso2 = locode[:2] if len(locode) >= 2 else ((best[3]["cc"] if best else None) or "")
        wpi_name = re.sub(r"\s+", " ", r["port_name"]).strip()
        name = o.get("display_name", wpi_name) if o else wpi_name
        base = slug(name) or f"wpi-{r['wpi_number']}"
        pid = base if base not in used_ids else f"{base}-{slug(iso2 or country)}"
        if pid in used_ids:
            pid = f"{base}-{r['wpi_number']}"
        used_ids.add(pid)

        if wd:
            claimed[wd["qid"]].append(r["wpi_number"])
        if best and (best[0] <= 10 or best[2]):
            coord_status = "corroborated"
        elif best:
            coord_status = "unconfirmed"
        elif conflict:
            coord_status = "disputed"
        else:
            coord_status = "single-source"
        water = r["world_water_body"].split(";")
        p = {
            "id": pid, "name": name, "country": country, "country_code": iso2 or None,
            "lat": round(o["lat"] if o else lat, 6), "lon": round(o["lon"] if o else lon, 6),
            "region": water[-1].strip() if water[0] else "Unknown",
            "sea": water[0].strip() if len(water) > 1 else None,
            "category": category(r, wd["classes"] if wd else set()),
            "harbor_size": r["harbor_size"] or None, "harbor_type": r["harbor_type"] or None,
            "unlocode": r["unlocode"].strip() or None, "wpi_number": int(r["wpi_number"]),
            "alternate_name": r["alternate_name"].strip() or None,
            "also_known_as": ([wpi_name] if wpi_name != name else []) + (o.get("also_known_as", []) if o else []) or None,
            "wikidata": wd["qid"] if wd else None, "website": wd["site"] if wd else None,
            "image": (commons_file_url(wd["image"]) if wd else None) if not (o and "image" in o) else o["image"],
            "image_reviewed": bool(o and o.get("image_review") and o.get("image", True) is not None) or None,
            "commons_category": wd["commons"] if wd else None,
            "position_source": "verified on satellite imagery" if o else "World Port Index",
            "aliases": alias_by_wpi.get(r["wpi_number"], []) or None,
        }
        if o and o.get("note"):
            p["notes"] = o["note"]
        if p["aliases"] and any(a.startswith("panama-") for a in p["aliases"]):
            p["notes"] = PANAMA_NOTE
        ports.append({k: v for k, v in p.items() if v is not None})
        evidence.append({
            "id": pid, "name": name, "country": country, "wpi_number": int(r["wpi_number"]),
            "lat": p["lat"], "lon": p["lon"], "category": p["category"], "coord_status": coord_status,
            "wikidata": wd["qid"] if wd else None, "wikidata_label": wd["label"] if wd else None,
            "wikidata_km": round(best[0], 2) if best else None, "locode_match": bool(best and best[2]),
            "name_score": round(best[1], 2) if best else None,
            "conflict": {"qid": conflict[1]["qid"], "label": conflict[1]["label"], "km": round(conflict[0], 1)}
            if conflict and not best else None,
            "wikidata_mirror_only": mirrored and not best,
            "has_image": bool(p.get("image")), "image_review": o.get("image_review") if o else None, "has_commons_category": bool(wd and wd["commons"]),
            "satellite_check": o.get("checked") if o else None, "override": o or None,
        })
    for qid, nums in claimed.items():
        if len(nums) > 1:
            for e in evidence:
                if e["wikidata"] == qid:
                    e["shared_wikidata"] = nums
    OUT.write_text(json.dumps({
        "catalogue_version": CATALOGUE_VERSION,
        "provenance": ("NGA World Port Index (Pub. 150, public domain) cross-checked against Wikidata (CC0). "
                       "Positions are WPI harbour positions (about 1-2 km precision) unless marked as verified on "
                       "satellite imagery. See docs/PORT_DATA_VALIDATION.md."),
        "ports": ports,
    }, separators=(",", ":"), ensure_ascii=False))
    EVIDENCE.write_text(json.dumps(evidence, indent=0, ensure_ascii=False))
    c = defaultdict(int)
    for e in evidence:
        c[e["coord_status"]] += 1
    print(f"{len(ports)} ports -> {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KiB); coords: {dict(c)}")
    missing = [k for k, v in SEED_ALIASES.items() if not any(e["wpi_number"] == int(v) for e in evidence)]
    if missing:
        print("seed aliases not found in WPI:", missing)


if __name__ == "__main__":
    main()
