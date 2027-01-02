"""Maps the engine's forecast samples onto route segments. A segment takes the most adverse value among its samples
(highest sea, wind and current, lowest visibility), with direction and period from that same sample. Missing stays null.
"""
import math
from datetime import datetime, timedelta

from .common import parse
from .geometry import Segment

USABLE = {"ok", "interpolated", "stale"}
NEAREST_LIMIT_NM = 60       # a segment without a sample of its own may borrow one this close to its middle
FIELDS = ("waveHeightM", "waveDirectionDeg", "wavePeriodS", "windSpeedMs", "windDirectionDeg", "windGustMs",
          "currentSpeedMs", "currentDirectionDeg", "visibilityM")
UNAVAILABLE = {**dict.fromkeys(FIELDS), "status": "UNAVAILABLE"}


def map_conditions(segments: list[Segment], response: dict, requested_at: datetime) -> list[dict]:
    values: dict[int, dict[str, dict]] = {}
    for v in response["values"]:
        if v.get("quality") in USABLE and isinstance(v.get("value"), (int, float)) and math.isfinite(v["value"]):
            values.setdefault(v["sample_index"], {})[v["variable"]] = v
    samples = [(s["distance_from_start_km"] / 1.852, values.get(s["index"], {})) for s in response["samples"]]
    return [_segment(_samples_of(seg, samples), requested_at) for seg in segments]


def _samples_of(seg: Segment, samples) -> list[dict]:
    inside = [v for d, v in samples if seg.start_nm - 0.01 <= d <= seg.end_nm + 0.01]
    if inside:
        return inside
    middle = (seg.start_nm + seg.end_nm) / 2
    near = [(abs(d - middle), i) for i, (d, _) in enumerate(samples) if abs(d - middle) <= NEAREST_LIMIT_NM]
    return [samples[min(near)[1]][1]] if near else []


def _segment(samples: list[dict], requested_at: datetime) -> dict:
    used = [v for s in samples for v in s.values()]
    if not used:
        return dict(UNAVAILABLE)

    def worst(variable: str) -> dict:
        known = [s for s in samples if variable in s]
        return max(known, key=lambda s: s[variable]["value"]) if known else {}

    def get(sample: dict, variable: str):
        return sample[variable]["value"] if variable in sample else None

    sea, wind, current = worst("wave_height"), worst("wind_speed_10m"), worst("current_speed")
    cached = any(v["quality"] == "stale" or (v.get("retrieved_at") and parse(v["retrieved_at"])
                                             < requested_at - timedelta(seconds=30)) for v in used)
    return {"waveHeightM": get(sea, "wave_height"), "waveDirectionDeg": get(sea, "wave_direction"),
            "wavePeriodS": get(sea, "wave_period"), "windSpeedMs": get(wind, "wind_speed_10m"),
            "windDirectionDeg": get(wind, "wind_direction_10m"), "windGustMs": get(worst("wind_gusts_10m"), "wind_gusts_10m"),
            "currentSpeedMs": get(current, "current_speed"), "currentDirectionDeg": get(current, "current_direction"),
            "visibilityM": min((s["visibility"]["value"] for s in samples if "visibility" in s), default=None),
            "status": "CACHED" if cached else "LIVE"}


def coverage(segments: list[Segment], conditions: list[dict]) -> float:
    """Distance-weighted share of the route with wave height and wind speed, each counting half."""
    got = sum(s.distance_nm * 0.5 * ((c["waveHeightM"] is not None) + (c["windSpeedMs"] is not None))
              for s, c in zip(segments, conditions))
    return round(got / sum(s.distance_nm for s in segments), 3)


def wave_coverage(segments: list[Segment], conditions: list[dict]) -> float:
    """Distance-weighted share of the route with a wave height: where a vessel's wave limit could be checked."""
    got = sum(s.distance_nm for s, c in zip(segments, conditions) if c["waveHeightM"] is not None)
    return round(got / sum(s.distance_nm for s in segments), 3)


def highest(conditions: list[dict], key: str):
    return max((c[key] for c in conditions if c[key] is not None), default=None)


def lowest(conditions: list[dict], key: str):
    return min((c[key] for c in conditions if c[key] is not None), default=None)
