"""Turns a validated request into the contract's response. All routes are scored in one vectorised batch."""
from __future__ import annotations

import numpy as np

from . import features as f
from .artifacts import Bundle
from .model import GROUPS
from .risk_scale import classify
from .schemas import PredictRequest

FUEL_METHOD = "ml_multiplier_on_cube_law"
FUEL_METHOD_ABSTAINED = "not_estimated"
SPEED_RATIO_RANGE = (0.5, 1.3)          # same validity range as the product's cube-law baseline
_BEAUFORT = (0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7)
_MISSING = {"wave_height_m": "wave height", "wind_speed_ms": "wind speed", "visibility_m": "visibility",
            "current_speed_ms": "current", "security_level": "security level",
            "in_restricted_passage": "restricted-passage status"}
_RANGE_NAMES = {"dwt_t": "deadweight", "length_m": "length", "beam_m": "beam", "speed_kn": "speed",
                "wave_height_m": "wave height", "wave_period_s": "wave period", "wind_speed_ms": "wind speed",
                "wind_gust_ms": "wind gust", "current_speed_ms": "current speed", "visibility_m": "visibility"}


def _raw(request: PredictRequest) -> f.Raw:
    segments = [s for r in request.routes for s in r.segments]
    n, vessel = len(segments), request.vessel
    raw = {c: np.array([getattr(s, c) for s in segments], dtype=float)      # None becomes NaN
           for c in f.RAW_COLUMNS if c not in f.VESSEL_COLUMNS}
    for c in f.VESSEL_COLUMNS:
        value = f.VESSEL_TYPES.index(vessel.vessel_type) if c == "vessel_type" else getattr(vessel, c)
        raw[c] = np.full(n, np.nan if value is None else float(value))
    return raw


def _label(group: str, s) -> str:
    value = getattr(s, group)
    if value is None:
        text = _MISSING[group]
        return f"{text[0].upper()}{text[1:]} unknown"
    if group == "wave_height_m":
        text = f"Wave height {value:.1f} m"
        if s.wave_direction_deg is not None:
            angle = float(f.encounter_deg(s.wave_direction_deg, s.heading_deg))
            text += ", head seas" if angle < 45 else ", following seas" if angle > 135 else ", beam seas"
        return text
    if group == "wind_speed_ms":
        text = f"Wind {value:.1f} m/s (Beaufort {int(np.searchsorted(_BEAUFORT, value, side='right'))})"
        return text if s.wind_gust_ms is None else f"{text}, gusts {s.wind_gust_ms:.1f} m/s"
    if group == "visibility_m":
        return f"Visibility {value / 1000:.1f} km" if value >= 1000 else f"Visibility {value:.0f} m"
    if group == "current_speed_ms":
        return f"Current {value:.1f} m/s"
    if group == "security_level":
        return f"Security level {value} of 4"
    return "Restricted passage" if value else "Open water"


def _contributions(segment, row, score: float) -> list[dict]:
    items = [{"feature": g, "label": _label(g, segment), "contribution": round(float(v), 2)} for g, v in zip(GROUPS, row)]
    items.sort(key=lambda i: -abs(i["contribution"]))
    # Rounding is absorbed here, so the list always adds up to the score shown.
    rest = round(score - sum(i["contribution"] for i in items), 2)
    return items + [{"feature": "calm_reference", "label": "Same vessel in calm conditions", "contribution": rest}]


def _explanation(segments: list[dict], hours: np.ndarray, route_score: float, coverage: float) -> list[str]:
    scores = np.array([s["score"] for s in segments])
    worst = segments[int(np.argmax(scores))]
    out = [f"The worst segment ({worst['index']}) scores {worst['score']:.0f} ({worst['classification']}) and sets the level "
           "of the route score."]
    drivers = [c for c in worst["contributions"] if c["contribution"] >= 3 and c["feature"] != "calm_reference"][:3]
    if drivers:
        out.append("Main factors there: " + "; ".join(f"{c['label']} (+{c['contribution']:.0f})" for c in drivers) + ".")
    elevated = float(hours[scores >= 50].sum())
    if elevated > 0:
        out.append(f"About {elevated:.1f} of {hours.sum():.1f} hours are on segments rated HIGH or SEVERE.")
    if route_score - worst["score"] >= 0.5:
        out.append(f"Time spent at elevated risk adds {route_score - worst['score']:.1f} points.")
    if any({"Wave height unknown", "Wind speed unknown"} <= {c["label"] for c in s["contributions"]}
           for s in segments):
        out.append("Segments with neither wave height nor wind speed are rated at least MODERATE, because unknown is not low.")
    if coverage < 1:
        out.append(f"{coverage:.0%} of the weather and ocean inputs were available; missing inputs are treated as unknown.")
    return out


def _coverage(raw: f.Raw) -> float:
    """Distance-weighted share of the nine weather and ocean inputs that have a value."""
    present = np.mean([~np.isnan(raw[c]) for c in f.WEATHER_COLUMNS], axis=0)
    total = raw["distance_nm"].sum()
    return float((present * raw["distance_nm"]).sum() / total) if total > 0 else float(present.mean())


def _warnings(raw: f.Raw, vessel) -> list[str]:
    n, out = len(raw["speed_kn"]), []
    for column, text in _MISSING.items():
        k = int(np.isnan(raw[column]).sum())
        if k:
            out.append(f"No {text} for {k} of {n} segments: treated as unknown, not as zero.")
    if np.isnan(raw["length_m"][0]) and np.isnan(raw["dwt_t"][0]):
        out.append("Vessel length and deadweight are unknown, so the effect of ship size on risk is uncertain.")
    _, clamped = f.clamp_to_training_range(raw)
    for column, k in clamped.items():
        lo, hi = f.TRAINING_RANGE[column]
        out.append(f"{_RANGE_NAMES[column].capitalize()} is outside the trained range ({lo:g}-{hi:g}) on {k} of {n} "
                   "segments; the nearest trained value was used and the real effect may be larger.")
    if np.any(raw["wind_gust_ms"] < raw["wind_speed_ms"]):
        out.append("Some gusts are below the mean wind; the mean wind was used instead.")
    sog = raw["speed_kn"] + np.nan_to_num(f.along_track_current_ms(raw)) * f.KN_PER_MS
    if np.any(sog < f.MIN_SOG_KN):
        out.append("The opposing current is about as fast as the vessel on part of the route; time and fuel there are not "
                   "reliable.")
    if np.any(raw["speed_kn"] > 1.2 * vessel.service_speed_kn):
        out.append("The planned speed is more than 20 % above the vessel's service speed.")
    return out


def _fuel(model, raw, value, low, high, segments, vessel) -> tuple[dict, list[str]]:
    reason = None
    if vessel.ref_speed_kn is None or vessel.ref_consumption_tpd is None:
        reason = ("Fuel is not estimated: the vessel has no reference speed and consumption, and no default curve is "
                  "invented.")
    else:
        ratio = raw["speed_kn"] / vessel.ref_speed_kn
        if ratio.min() < SPEED_RATIO_RANGE[0] or ratio.max() > SPEED_RATIO_RANGE[1]:
            reason = (f"Fuel is not estimated: the planned speed is {ratio.min():.2f}-{ratio.max():.2f} times the reference "
                      "speed, outside the usable range of 0.5-1.3.")
    if reason:
        return {"value_t": None, "low_t": None, "high_t": None, "method": FUEL_METHOD_ABSTAINED,
                "segments": [{"index": s.index, "value_t": None} for s in segments], "assumptions": [reason]}, [reason]
    route = model.route(raw, value, low, high)
    assumptions = [
        f"Cube law from the reference point {vessel.ref_consumption_tpd:g} t/day at {vessel.ref_speed_kn:g} kn, adjusted by "
        "a model trained on synthetic data.",
        "speed_kn is speed through water and is held constant; port time, anchoring and auxiliary load are not included.",
        "The range is a 90 % interval on synthetic voyages, not on real ones."]
    unknown = int(np.isnan(f.along_track_current_ms(raw)).sum())
    if unknown:
        assumptions.append(f"Current is unknown on {unknown} of {len(segments)} segments: no correction was applied there and the range was "
                           "widened by 0.5 m/s of current either way.")
    if np.isnan(raw["load_factor"][0]):
        assumptions.append("Load factor is unknown; the range reflects that.")
    return {"value_t": round(route.value, 2), "low_t": round(route.low, 2), "high_t": round(route.high, 2),
            "method": FUEL_METHOD, "segments": [{"index": s.index, "value_t": round(float(v), 3)}
                                                for s, v in zip(segments, value)], "assumptions": assumptions}, []


def model_info(bundle: Bundle) -> dict:
    keys = ("name", "version", "training_data", "trained_at", "validated", "notice")
    return {m: {k: bundle.cards[m][k] for k in keys} for m in ("risk", "fuel")}


def predict(bundle: Bundle, request: PredictRequest) -> dict:
    batch = _raw(request)
    hours = f.segment_hours(batch)
    score, low, high = bundle.risk.segments(batch)
    shap, _ = bundle.risk.contributions(batch)
    has_reference = request.vessel.ref_speed_kn is not None and request.vessel.ref_consumption_tpd is not None
    fuel = bundle.fuel.segments(batch) if has_reference else (score, score, score)     # not read without a reference

    routes, start = [], 0
    for route in request.routes:
        part = slice(start, start + len(route.segments))
        start = part.stop
        raw = {k: v[part] for k, v in batch.items()}
        interval = bundle.risk.route(raw, score[part], low[part], high[part], hours[part])
        segments = []
        for i, s in enumerate(route.segments, start=part.start):
            value = round(float(score[i]), 2)
            segments.append({"index": s.index, "score": value, "low": round(float(low[i]), 2),
                             "high": round(float(high[i]), 2), "classification": classify(value),
                             "contributions": _contributions(s, shap[i], value)})
        value, coverage = round(interval.value, 2), _coverage(raw)
        fuel_out, fuel_warnings = _fuel(bundle.fuel, raw, *(a[part] for a in fuel), route.segments, request.vessel)
        routes.append({
            "candidate_id": route.candidate_id,
            "risk": {"score": value, "low": round(interval.low, 2), "high": round(interval.high, 2),
                     "classification": classify(value), "segments": segments,
                     "explanation": _explanation(segments, hours[part], value, coverage)},
            "fuel": fuel_out, "data_coverage": round(coverage, 4),
            "warnings": _warnings(raw, request.vessel) + fuel_warnings})
    return {"routes": routes, "models": model_info(bundle)}
