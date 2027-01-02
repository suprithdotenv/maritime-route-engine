"""Prediction core shared by evaluation and serving: point, interval and contributions for risk and fuel."""
from __future__ import annotations

from dataclasses import dataclass
from math import factorial

import numpy as np

from . import features as f
from .risk_scale import aggregate_route, floors

MISSING_CURRENT_MS = 0.5       # assumed along-track current range when the current is unknown

# Inputs that are switched to a calm reference together when a contribution is computed.
CALM_REFERENCE: dict[str, dict[str, float]] = {
    "wave_height_m": {"wave_height_m": 0.5, "wave_period_s": 6.0, "wave_direction_deg": 0.0},
    "wind_speed_ms": {"wind_speed_ms": 3.0, "wind_gust_ms": 4.0, "wind_direction_deg": 0.0},
    "visibility_m": {"visibility_m": 20_000.0},
    "current_speed_ms": {"current_speed_ms": 0.1, "current_direction_deg": 0.0},
    "security_level": {"security_level": 0.0},
    "in_restricted_passage": {"in_restricted_passage": 0.0},
}
GROUPS = tuple(CALM_REFERENCE)


@dataclass
class RouteInterval:
    value: float
    low: float
    high: float


def coverage_stratum(core_coverage: float) -> int:
    """Route stratum by the share of core inputs present: 0 nearly complete, 1 partial, 2 nearly none."""
    return 0 if core_coverage >= 0.8 else (2 if core_coverage < 0.2 else 1)


def core_coverage(raw: f.Raw, core: tuple[str, ...], weights: np.ndarray) -> float:
    present = np.mean([~np.isnan(raw[c]) for c in core], axis=0)
    total = float(np.sum(weights))
    return float(np.sum(present * weights) / total) if total > 0 else float(np.mean(present))


def band_group(raw: f.Raw) -> np.ndarray:
    """0-11: which core inputs are missing (wave height, wind speed, and how many of visibility and security level)."""
    wave, wind, visibility, security = (np.isnan(raw[c]).astype(int) for c in f.RISK_CORE)
    return wave * 6 + wind * 3 + visibility + security


class RiskModel:
    """Monotonic gradient-boosted trees for the score, then the documented floors.

    The interval is a non-decreasing function of the model score for each pattern of missing inputs, plus a conformal
    offset. This keeps both bounds monotonic as well. Quantile-loss trees were tried and rejected: scikit-learn
    re-estimates their leaf values after growing each tree, and the monotonic constraints no longer hold.
    """

    def __init__(self, estimators: dict, calibration: dict):
        self.estimators, self.calibration = estimators, calibration

    def score(self, raw: f.Raw, floor: bool = True) -> np.ndarray:
        value = np.clip(self.estimators["point"].predict(f.risk_matrix(raw)), 0, 100)
        return np.maximum(value, floors(raw)[0]) if floor else value

    def raw_quantiles(self, raw: f.Raw) -> tuple[np.ndarray, np.ndarray]:
        score, group = self.score(raw, floor=False), band_group(raw)
        low, high = np.empty(len(score)), np.empty(len(score))
        for g in np.unique(group):
            band, rows = self.calibration["bands"][g], group == g
            low[rows] = np.interp(score[rows], band["score"], band["low"])
            high[rows] = np.interp(score[rows], band["score"], band["high"])
        return low, high

    def segments(self, raw: f.Raw) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        score = self.score(raw)
        low, high = self.raw_quantiles(raw)
        offset = np.array(self.calibration["segment_offsets"])[f.missing_stratum(raw, f.RISK_CORE)]
        low = np.maximum(np.clip(low - offset, 0, 100), floors(raw)[1])
        return score, np.minimum(low, score), np.maximum(np.clip(high + offset, 0, 100), score)

    def route(self, raw: f.Raw, score, low, high, hours, calibrated: bool = True) -> RouteInterval:
        value, lo, hi = (aggregate_route(s, hours) for s in (score, low, high))
        if calibrated:
            stratum = coverage_stratum(core_coverage(raw, f.RISK_CORE, raw["distance_nm"]))
            offset = self.calibration["route_offsets"][stratum]
            lo, hi = np.clip(lo - offset, 0, 100), np.clip(hi + offset, 0, 100)
            lo = max(lo, float(np.max(floors(raw)[1])))
        return RouteInterval(value, float(min(lo, value)), float(max(hi, value)))

    def contributions(self, raw: f.Raw) -> tuple[np.ndarray, np.ndarray]:
        """Exact Shapley values of the input groups against a calm reference, for the served score.

        Every combination of "actual" and "calm" groups goes through the same function that produces
        the score, floors included. So calm-reference score + sum of contributions = score, exactly.
        Returns (segments x groups, calm-reference score per segment).
        """
        n = len(raw["speed_kn"])
        # A group that already sits at its reference on every segment contributes exactly 0 and need not be evaluated.
        used = [g for g, group in enumerate(GROUPS) if any(
            not np.all(raw[c] == (raw["heading_deg"] if c.endswith("direction_deg") else v))
            for c, v in CALM_REFERENCE[group].items())]
        k = len(used)
        masks = np.arange(1 << k)
        active = (masks[:, None] >> np.arange(k)) & 1 == 1                # combinations x groups
        tiled = {c: np.tile(v, len(masks)) for c, v in raw.items()}
        for bit, g in enumerate(used):
            calm = np.repeat(~active[:, bit], n)
            for column, value in CALM_REFERENCE[GROUPS[g]].items():
                reference = np.tile(raw["heading_deg"], len(masks)) if column.endswith("direction_deg") else value
                tiled[column] = np.where(calm, reference, tiled[column])
        values = self.score(tiled).reshape(len(masks), n)
        size = active.sum(axis=1)
        out = np.zeros((n, len(GROUPS)))
        for bit, g in enumerate(used):
            without = masks[~active[:, bit]]
            weight = np.array([factorial(s) * factorial(k - s - 1) / factorial(k) for s in size[without]])
            out[:, g] = weight @ (values[without | (1 << bit)] - values[without])
        return out, values[0]


class FuelModel:
    """Trees predict log(actual / cube-law daily fuel); the vessel's own reference point sets the scale."""

    def __init__(self, estimators: dict, calibration: dict):
        self.estimators, self.calibration = estimators, calibration

    def multiplier(self, raw: f.Raw) -> np.ndarray:
        return np.exp(self.estimators["point"].predict(f.fuel_matrix(raw)))

    def segments(self, raw: f.Raw) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Tonnes per segment: value, low, high."""
        x = f.fuel_matrix(raw)
        point, low, high = (self.estimators[k].predict(x) for k in ("point", "low", "high"))
        offset = np.array(self.calibration["segment_offsets"])[f.missing_stratum(raw, f.FUEL_CORE)]
        low, high = np.minimum(low - offset, point), np.maximum(high + offset, point)
        tpd = f.cube_law_tpd(raw)
        along = f.along_track_current_ms(raw)
        unknown = np.where(np.isnan(along), MISSING_CURRENT_MS, 0.0)
        hours = f.segment_hours(raw, along)
        known = np.nan_to_num(along, nan=0.0)
        fast, slow = f.segment_hours(raw, known + unknown), f.segment_hours(raw, known - unknown)
        return tpd * np.exp(point) * hours / 24, tpd * np.exp(low) * fast / 24, tpd * np.exp(high) * slow / 24

    def route(self, raw: f.Raw, value, low, high, calibrated: bool = True) -> RouteInterval:
        v, lo, hi = float(np.sum(value)), float(np.sum(low)), float(np.sum(high))
        if calibrated:
            stratum = coverage_stratum(core_coverage(raw, f.FUEL_CORE, raw["distance_nm"]))
            offset = self.calibration["route_offsets"][stratum] * v
            lo, hi = max(0.0, lo - offset), hi + offset
        return RouteInterval(v, min(lo, v), max(hi, v))
