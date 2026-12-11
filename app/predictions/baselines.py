"""Phase 3 deterministic baselines for ETA, fuel and CO2 (no ML; no invented training data).

ETA  : time = distance / SOG. SOG = speed through water, plus the along-track component of the ocean current
       wherever provider data exists (quality "ok"). Segments without data use STW only, and the coverage
       is reported. If no current data is available, the result says no correction was applied.
Fuel : propeller (cube) law against the vessel's own reference point: daily_fuel = ref_tpd * (v / v_ref)^3.
       This is an approximation: it ignores hull fouling, draft, trim, waves and wind. It is only meaningful
       near the reference speed, and the method abstains outside 0.5x to 1.3x of v_ref.
CO2  : fuel mass x IMO carbon factor Cf (MEPC.308(73) values, t CO2 per t fuel).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, asdict
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Sequence, Tuple

from pyproj import Geod

KM_PER_NM = 1.852
METHOD_VERSION = "baselines/1.0.0"
CO2_FACTORS = {"HFO": 3.114, "LFO": 3.151, "MDO": 3.206, "MGO": 3.206, "LNG": 2.750, "VLSFO": 3.151}
_GEOD = Geod(ellps="WGS84")


@dataclass
class Estimate:
    quantity: str
    value: Optional[float]
    units: str
    method: str
    method_version: str = METHOD_VERSION
    low: Optional[float] = None
    high: Optional[float] = None
    assumptions: List[str] = field(default_factory=list)
    coverage: Optional[float] = None
    abstained: bool = False
    reason: str = ""

    def to_dict(self):
        return asdict(self)


def _along_track_current(route: Sequence[Tuple[float, float]], samples: Sequence[dict],
                         values: Sequence[dict]) -> Dict[int, float]:
    """Along-track current (m/s) per sample index, where speed and direction are both 'ok'."""
    sp = {v["sample_index"]: v["value"] for v in values if v["variable"] == "current_speed" and v["quality"] == "ok"}
    dr = {v["sample_index"]: v["value"] for v in values if v["variable"] == "current_direction" and v["quality"] == "ok"}
    out = {}
    for i, s in enumerate(samples):
        if s["index"] in sp and s["index"] in dr and i + 1 < len(samples):
            nxt = samples[i + 1]
            course, _, _ = _GEOD.inv(s["lon"], s["lat"], nxt["lon"], nxt["lat"])
            out[s["index"]] = sp[s["index"]] * math.cos(math.radians(dr[s["index"]] - course))
    return out


def estimate_eta(distance_km: float, speed_kn: float, departure: datetime,
                 conditions: Optional[dict] = None) -> Tuple[Estimate, Estimate]:
    """Returns (duration_hours, arrival_time_epoch-free ISO in assumptions) estimates."""
    stw_kmh = speed_kn * KM_PER_NM
    base_h = distance_km / stw_kmh
    assumptions = [f"Constant speed through water {speed_kn} kn.", "No port waiting, canal queue or slow steaming."]
    hours, coverage, low, high = base_h, None, None, None
    method = "distance_over_stw"
    if conditions and conditions.get("samples"):
        samples = conditions["samples"]
        at = _along_track_current(None, samples, conditions.get("values", []))
        n_seg = max(1, len(samples) - 1)
        coverage = round(len(at) / n_seg, 3)
        if at:
            method = "distance_over_sog_current_corrected"
            total_h, low_h, high_h = 0.0, 0.0, 0.0
            unbounded = False
            for i in range(len(samples) - 1):
                seg_km = samples[i + 1]["distance_from_start_km"] - samples[i]["distance_from_start_km"]
                c = at.get(samples[i]["index"])
                if c is None:
                    total_h += seg_km / stw_kmh
                    low_h += seg_km / stw_kmh
                    high_h += seg_km / stw_kmh
                    continue
                if stw_kmh + c * 3.6 <= 0.0:
                    reason = ("Forecast opposing current exceeds the speed through water on part of the route; "
                              "the vessel cannot make headway at this speed, so no ETA is given.")
                    return (Estimate("voyage_duration", None, "h", method, abstained=True, reason=reason,
                                     assumptions=assumptions, coverage=coverage),
                            Estimate("arrival_time_offset", None, "h after departure", method, abstained=True,
                                     reason=reason, assumptions=assumptions, coverage=coverage))
                sog = stw_kmh + c * 3.6
                total_h += seg_km / sog
                # interval: current effect between 0x and 2x the forecast value (forecast skill unknown)
                s_lo = max(1.0, stw_kmh + 2 * c * 3.6) if c > 0 else stw_kmh
                s_hi = stw_kmh if c > 0 else stw_kmh + 2 * c * 3.6
                if s_hi <= 0.0:
                    unbounded = True
                    s_hi = sog
                low_h += seg_km / s_lo
                high_h += seg_km / s_hi
            hours, low, high = total_h, low_h, (None if unbounded else high_h)
            if unbounded:
                assumptions.append("Upper sensitivity bound is unbounded (2x the opposing current exceeds STW).")
            assumptions.append("Along-track surface current applied per sample segment where forecast data exists; "
                               "low/high is a sensitivity range (0x-2x the forecast current effect), not a calibrated "
                               "confidence interval.")
        else:
            assumptions.append("No usable current data; no current correction applied.")
    dur = Estimate("voyage_duration", round(hours, 2), "h", method, low=_r(low), high=_r(high),
                   assumptions=assumptions, coverage=coverage)
    arr = Estimate("arrival_time_offset", round(hours, 2), "h after departure", method, low=_r(low), high=_r(high),
                   assumptions=assumptions + [f"Departure {departure.isoformat()}; ETA "
                                              f"{(departure + timedelta(hours=hours)).isoformat()}"],
                   coverage=coverage)
    return dur, arr


def estimate_fuel(duration_h: float, speed_kn: float, ref_speed_kn: Optional[float],
                  ref_consumption_tpd: Optional[float], fuel_type: str = "VLSFO") -> Tuple[Estimate, Estimate]:
    if not ref_speed_kn or not ref_consumption_tpd:
        reason = "Vessel has no reference speed/consumption point; fuel is not estimated (no default curve invented)."
        return (Estimate("fuel", None, "t", "cube_law", abstained=True, reason=reason),
                Estimate("co2", None, "t", "imo_cf", abstained=True, reason=reason))
    ratio = speed_kn / ref_speed_kn
    if not 0.5 <= ratio <= 1.3:
        reason = f"Planned speed is {ratio:.2f}x the reference speed; cube law is unreliable outside 0.5-1.3x."
        return (Estimate("fuel", None, "t", "cube_law", abstained=True, reason=reason),
                Estimate("co2", None, "t", "imo_cf", abstained=True, reason=reason))
    fuel = ref_consumption_tpd * ratio ** 3 * duration_h / 24.0
    a = [f"Cube law from vessel reference point {ref_consumption_tpd} t/day at {ref_speed_kn} kn.",
         "Calm-water approximation: weather, fouling, draft and trim not modelled.",
         "Uncertainty is NOT quantified: no interval until calibrated against this vessel's voyage data."]
    f = Estimate("fuel", round(fuel, 2), "t", "cube_law", assumptions=a)
    cf = CO2_FACTORS.get(fuel_type.upper())
    if cf is None:
        co2 = Estimate("co2", None, "t", "imo_cf", abstained=True, reason=f"No IMO Cf for fuel type '{fuel_type}'.")
    else:
        co2 = Estimate("co2", round(fuel * cf, 2), "t", "imo_cf",
                       assumptions=[f"IMO carbon factor Cf={cf} t CO2/t {fuel_type.upper()} (MEPC.308(73))."])
    return f, co2


def _r(x):
    return None if x is None else round(x, 2)
