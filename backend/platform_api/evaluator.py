"""Evaluates route geometries: segments, forecast, security areas, then one prediction call for all of them. Used for
planning and for the remaining route of an active voyage. A missing input degrades the result in a stated way; nothing
is filled in."""
import logging
import math
import time
from datetime import datetime

from . import areas
from .clients import MlService, RouteEngine, Unavailable
from .common import after, iso, now, source
from .conditions import UNAVAILABLE, coverage, highest, lowest, map_conditions, wave_coverage
from .geometry import Route, Segment

log = logging.getLogger("platform.evaluator")
SEGMENT_NM, MAX_SEGMENTS = 120, 120
FORECAST_BUDGET_S = 60         # no forecast call starts later, so that a whole plan fits in the proxy's 180 s
RISK_CLASSES = {"LOW", "MODERATE", "HIGH", "SEVERE"}
CO2 = {"HFO": 3.114, "LFO": 3.151, "MDO": 3.206, "MGO": 3.206, "LNG": 2.750, "VLSFO": 3.151}   # as the route engine
BASELINE, BASELINE_BAND = "cube_law_baseline", 0.20     # the band is an assumption, not a statistical interval
# Narrow passages with little room to manoeuvre: rough (west, south, east, north) boxes, used only as a model feature.
CONFINED = ((32.2, 29.8, 32.7, 31.4), (43.0, 12.3, 43.8, 13.2), (55.8, 25.8, 57.0, 27.0), (99.5, 1.0, 104.6, 4.0),
            (-6.2, 35.7, -5.2, 36.2), (0.9, 50.7, 2.2, 51.4), (26.0, 40.0, 29.3, 41.3), (-80.1, 8.8, -79.4, 9.5))


class Evaluator:
    def __init__(self, engine: RouteEngine, ml: MlService):
        self.engine, self.ml = engine, ml

    def evaluate(self, inputs: list[tuple[str, list]], vessel: dict, load_factor: float | None, speed_kn: float,
                 departure: datetime, client_ip: str | None, started: float) -> dict:
        """`inputs` are (id, coordinates); `started` (monotonic) bounds the time spent on forecasts."""
        legs = []
        for rid, coords in inputs:
            route = Route(coords)
            legs.append((rid, route, route.segments(SEGMENT_NM, MAX_SEGMENTS)))
        warnings: list[str] = []
        weather, weather_source, note = self._forecast(legs, departure, speed_kn, client_ip, started)
        if note:
            warnings.append(note)
        crossings = {rid: areas.crossings([s.coordinates for s in segs]) for rid, _, segs in legs}
        prediction = self._predict(legs, weather, crossings, vessel, load_factor, speed_kn, departure)
        if prediction is None:
            warnings.append("The prediction service is unavailable: operational risk is unknown and fuel, where shown, is "
                            "a calm-water estimate.")
        routes = [_assemble(rid, route, segs, weather[rid], crossings[rid], prediction and prediction["routes"][rid],
                            vessel, speed_kn, departure) for rid, route, segs in legs]
        models = prediction and prediction["models"]
        sources = [weather_source, areas.data_source(), _model_source("RISK_MODEL", models and models["risk"])]
        if models and all(r["fuel"] and r["fuel"]["method"] != BASELINE for r in routes):
            sources.append(_model_source("FUEL_MODEL", models["fuel"]))
        else:
            sources.append(source("FUEL_MODEL", "ml-service", "UNAVAILABLE", note=(
                "Replaced by the vessel's cube-law baseline." if routes[0]["fuel"]
                else "No fuel estimate: the vessel has no usable reference speed and consumption.")))
        return {"routes": routes, "sources": sources, "warnings": warnings,
                "models": models and {k: _model_info(models[k]) for k in ("risk", "fuel")},
                "degraded": prediction is None or all(r["weather"]["coverage"] == 0 for r in routes)}

    def _forecast(self, legs, departure, speed_kn, client_ip, started):
        by_route = {rid: [dict(UNAVAILABLE) for _ in segs] for rid, _, segs in legs}
        provider, warning = None, None
        for rid, route, segs in legs:       # one at a time: the engine admits a single request per client
            if time.monotonic() - started > FORECAST_BUDGET_S:
                warning = "Planning took long, so forecasts were not fetched for every route."
                break
            requested = now()
            try:
                answer = self.engine.conditions(route.points, departure, speed_kn, client_ip)
                provider = answer["provider"]
                if not provider.get("configured"):
                    warning = "No weather provider is configured, so weather and sea conditions are unknown."
                    break
                by_route[rid] = map_conditions(segs, answer, requested)
            except (Unavailable, KeyError, TypeError, ValueError) as e:
                log.warning("Route conditions unavailable: %s %s", type(e).__name__, e)
                warning = "Weather and sea conditions could not be fetched for every route."
                break
        name = (provider or {}).get("name") or "route-engine environment"
        statuses = {c["status"] for cs in by_route.values() for c in cs}
        if statuses == {"UNAVAILABLE"}:
            warning = warning or "The provider has no forecast for this route and time."
            return by_route, source("WEATHER_OCEAN", name, "UNAVAILABLE", note=warning), warning
        length = sum(route.length_nm for _, route, _ in legs)
        covered = sum(coverage(segs, by_route[rid]) * route.length_nm for rid, route, segs in legs)
        return by_route, source(
            "WEATHER_OCEAN", name, "CACHED" if "CACHED" in statuses else "LIVE", now(), round(covered / length, 3),
            (provider or {}).get("attribution"),
            "Nearest hourly forecast at each position. Beyond the forecast horizon values are missing."), warning

    def _predict(self, legs, weather, crossings, v, load_factor, speed_kn, departure) -> dict | None:
        """None unless a complete, plausible prediction was obtained for every route."""
        body = {"vessel": {"vessel_type": v["vesselType"], "dwt_t": v["dwtT"], "length_m": v["lengthM"],
                           "beam_m": v["beamM"], "design_draft_m": v["designDraftM"],
                           "service_speed_kn": v["serviceSpeedKn"], "ref_speed_kn": v["refSpeedKn"],
                           "ref_consumption_tpd": v["refConsumptionTpd"], "load_factor": load_factor},
                "routes": [{"candidate_id": rid, "segments": [
                    _features(s, route, weather[rid][s.index], _level(crossings[rid], s.index), speed_kn, departure)
                    for s in segs]} for rid, route, segs in legs]}
        try:
            answer = self.ml.predict(body)
            routes = {r["candidate_id"]: r for r in answer["routes"]}
            for rid, _, segs in legs:
                risk = routes[rid]["risk"]
                if not 0 <= risk["score"] <= 100 or risk["classification"] not in RISK_CLASSES \
                        or len(risk["segments"]) != len(segs):
                    raise ValueError("implausible risk prediction")
            return {"routes": routes, "models": {k: answer["models"][k] for k in ("risk", "fuel")}}
        except (Unavailable, KeyError, TypeError, ValueError) as e:
            log.warning("No usable prediction: %s %s", type(e).__name__, e)
            return None


def _level(crossings: list[dict], index: int) -> int:
    return max((c["level"] for c in crossings if c["line"] == index), default=0)


def _features(s: Segment, route: Route, c: dict, level: int, speed_kn: float, departure: datetime) -> dict:
    middle_nm = (s.start_nm + s.end_nm) / 2
    lon, lat = route.point_at(middle_nm)
    return {"index": s.index, "lon": lon, "lat": lat, "heading_deg": s.heading_deg, "distance_nm": s.distance_nm,
            "speed_kn": speed_kn, "month": after(departure, middle_nm / speed_kn).month,
            "wave_height_m": c["waveHeightM"], "wave_period_s": c["wavePeriodS"],
            "wave_direction_deg": c["waveDirectionDeg"], "wind_speed_ms": c["windSpeedMs"],
            "wind_gust_ms": c["windGustMs"], "wind_direction_deg": c["windDirectionDeg"],
            "current_speed_ms": c["currentSpeedMs"], "current_direction_deg": c["currentDirectionDeg"],
            "visibility_m": c["visibilityM"], "security_level": level,
            "in_restricted_passage": any(w <= p[0] <= e and so <= p[1] <= n for p in s.coordinates
                                         for w, so, e, n in CONFINED)}


def cube_law_tonnes(v: dict, speed_kn: float, hours: float) -> float | None:
    """Calm-water baseline from the vessel's own reference point; abstains outside 0.5-1.3 times that speed."""
    if v["refSpeedKn"] is None or v["refConsumptionTpd"] is None:
        return None
    ratio = speed_kn / v["refSpeedKn"]
    return None if not 0.5 <= ratio <= 1.3 else v["refConsumptionTpd"] * ratio ** 3 * hours / 24


def _fuel(p: dict | None, v: dict, speed_kn: float, hours: float, warnings: list[str]) -> dict | None:
    co2 = CO2[v["fuelType"]]
    f = (p or {}).get("fuel") or {}
    if isinstance(f.get("value_t"), (int, float)) and math.isfinite(f["value_t"]) and f["value_t"] >= 0:
        return {"valueT": round(f["value_t"], 1), "lowT": f.get("low_t"), "highT": f.get("high_t"),
                "co2T": round(f["value_t"] * co2, 1), "method": f["method"]}
    t = cube_law_tonnes(v, speed_kn, hours)
    if t is None:
        return None     # the reason is given in the explanation
    warnings.append("Fuel is a calm-water cube-law estimate. Its range is an assumed ±20%, not a statistical interval.")
    return {"valueT": round(t, 1), "lowT": round(t * (1 - BASELINE_BAND), 1), "highT": round(t * (1 + BASELINE_BAND), 1),
            "co2T": round(t * co2, 1), "method": BASELINE}


def _point(p) -> list[float]:
    return [round(p[0], 6), round(p[1], 6)]      # about 0.1 m


def _assemble(rid, route: Route, segs, conditions, crossings, p, vessel, speed_kn, departure) -> dict:
    distance, hours = route.length_nm, route.length_nm / speed_kn
    warnings: list[str] = []
    fuel = _fuel(p, vessel, speed_kn, hours, warnings)
    baseline = fuel is not None and fuel["method"] == BASELINE
    risk, risks, fuels, explanation = None, {}, {}, []
    if p:
        r = p["risk"]
        risk = {"score": round(r["score"], 1), "low": r.get("low"), "high": r.get("high"),
                "classification": r["classification"]}
        explanation += r.get("explanation") or []
        risks = {s["index"]: s for s in r["segments"]}
        warnings += p.get("warnings") or []
        if fuel and not baseline:
            fuels = {s["index"]: s.get("value_t") for s in p["fuel"].get("segments") or []}
    if fuel is None:
        explanation.append("Fuel was not estimated: it needs the vessel's reference speed and consumption, and a planned "
                           "speed between 0.5 and 1.3 times that reference.")
    segments = []
    for s in segs:
        r = risks.get(s.index)
        t = fuel["valueT"] * s.distance_nm / distance if baseline else fuels.get(s.index)
        segments.append({
            "index": s.index, "start": _point(s.coordinates[0]), "end": _point(s.coordinates[-1]),
            "coordinates": [_point(c) for c in s.coordinates], "distanceNm": round(s.distance_nm, 2),
            "headingDeg": round(s.heading_deg, 1), "eta": iso(after(departure, s.end_nm / speed_kn)),
            "conditions": conditions[s.index], "securityLevel": _level(crossings, s.index),
            "riskScore": r and round(r["score"], 1), "riskClassification": r and r["classification"],
            "riskFactors": [{k: c[k] for k in ("feature", "label", "contribution")}
                            for c in (r.get("contributions") or [])] if r else [],
            "fuelT": None if t is None else round(t, 2)})
    exposure: dict[str, dict] = {}
    for c in crossings:
        a = exposure.setdefault(c["id"], {"id": c["id"], "name": c["name"], "level": c["level"], "distanceNm": 0.0})
        a["distanceNm"] += c["distanceNm"]
    return {"id": rid, "coordinates": [_point(c) for c in route.points], "segments": segments,
            "distanceNm": round(distance, 1), "durationHours": round(hours, 2), "eta": iso(after(departure, hours)),
            "weather": {"coverage": coverage(segs, conditions), "waveCoverage": wave_coverage(segs, conditions),
                        "maxWaveHeightM": highest(conditions, "waveHeightM"),
                        "maxWindSpeedMs": highest(conditions, "windSpeedMs"), "maxGustMs": highest(conditions, "windGustMs"),
                        "minVisibilityM": lowest(conditions, "visibilityM"),
                        "maxCurrentMs": highest(conditions, "currentSpeedMs")},
            "security": {"maxLevel": max((c["level"] for c in crossings), default=0),
                         "areas": [{**a, "distanceNm": round(a["distanceNm"], 1)} for a in exposure.values()]},
            "risk": risk, "fuel": fuel, "explanation": explanation, "warnings": warnings}


def _model_source(kind: str, m: dict | None) -> dict:
    if not m:
        return source(kind, "ml-service", "UNAVAILABLE", note="The prediction service did not answer.")
    return source(kind, f"{m['name']} {m['version']}", "SYNTHETIC" if m["training_data"] == "SYNTHETIC" else "LIVE", now(),
                  note=m.get("notice"))


def _model_info(m: dict) -> dict:
    return {"name": m["name"], "version": m["version"], "trainingData": m["training_data"],
            "trainedAt": m.get("trained_at"), "validated": bool(m["validated"]), "notice": m.get("notice")}
