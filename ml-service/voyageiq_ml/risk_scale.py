"""Risk classes, security floors and the route aggregation rule (used by training, evaluation and serving)."""
from __future__ import annotations

import numpy as np

CLASSES = ("LOW", "MODERATE", "HIGH", "SEVERE")
THRESHOLDS = (25.0, 50.0, 75.0)

# Security rule, applied after the model: level 4 alone always gives at least HIGH, level 3 at least MODERATE.
SCORE_FLOOR = np.array([0.0, 0.0, 0.0, 30.0, 55.0])
LOW_FLOOR = np.array([0.0, 0.0, 0.0, 25.0, 50.0])
# Unknown-weather rule: with neither wave height nor wind speed, a segment is never called LOW.
UNKNOWN_WEATHER_FLOOR = 25.0

EXPOSURE_ONSET = 25.0          # segment scores below this add no exposure
EXPOSURE_SHARE = 0.25          # exposure can close at most this share of the gap between the worst segment and 100
EXPOSURE_TIME_CONSTANT_H = 24.0


def classify(score: float) -> str:
    return CLASSES[int(np.searchsorted(THRESHOLDS, score, side="right"))]


def floors(raw: dict[str, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """(score floor, lower-bound floor) per segment. An unknown security level has no floor; it is warned about instead."""
    level = np.nan_to_num(raw["security_level"], nan=0.0).astype(int)
    unknown = np.isnan(raw["wave_height_m"]) & np.isnan(raw["wind_speed_ms"])
    return np.maximum(SCORE_FLOOR[level], np.where(unknown, UNKNOWN_WEATHER_FLOOR, 0.0)), LOW_FLOOR[level]


def aggregate_route(scores: np.ndarray, hours: np.ndarray) -> float:
    """Route risk = worst segment + a bounded increment for time spent at elevated risk.

        E = sum(hours * max(0, score - 25) / 75)            severity-weighted hours
        R = worst + 0.25 * (100 - worst) * (1 - exp(-E / 24))

    R is never below the worst segment, so a short severe stretch cannot be averaged away. Adding calm distance
    changes nothing, cutting a segment into pieces changes nothing, and raising any segment never lowers R.
    """
    worst = float(np.max(scores))
    severity = np.clip(scores - EXPOSURE_ONSET, 0, None) / (100 - EXPOSURE_ONSET)
    exposure = float(np.sum(hours * severity))
    return worst + EXPOSURE_SHARE * (100 - worst) * (1 - float(np.exp(-exposure / EXPOSURE_TIME_CONSTANT_H)))
