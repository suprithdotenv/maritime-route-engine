"""Feature building shared by training and serving, so both always see the same definitions.

Input is a dict of equally long float arrays, one value per segment (`RAW_COLUMNS`). Missing values are NaN and stay
NaN: nothing here fills them in. The gradient-boosted trees learn a separate branch for missing values, and the
number of missing inputs is an explicit feature.

Directions: wind and waves are where they come FROM, currents are where they flow TO. An encounter angle of 0 means
head wind or head sea.
"""
from __future__ import annotations

import numpy as np

G = 9.80665
KN_PER_MS = 1.943844
MIN_SOG_KN = 1.0
VESSEL_TYPES = ("container", "bulk_carrier", "tanker", "lng_carrier", "general_cargo", "ro_ro", "passenger", "other")

VESSEL_COLUMNS = ("vessel_type", "dwt_t", "length_m", "beam_m", "load_factor", "ref_speed_kn", "ref_consumption_tpd")
WEATHER_COLUMNS = ("wave_height_m", "wave_period_s", "wave_direction_deg", "wind_speed_ms", "wind_gust_ms",
                   "wind_direction_deg", "current_speed_ms", "current_direction_deg", "visibility_m")
RAW_COLUMNS = VESSEL_COLUMNS + ("speed_kn", "heading_deg", "distance_nm") + WEATHER_COLUMNS + (
    "security_level", "in_restricted_passage")

# The generator stays inside these limits. Model features are clamped to them, because trees cannot extrapolate; serving
# warns when that happens. Time and the cube law always use the unclamped values.
TRAINING_RANGE = {
    "dwt_t": (1_000.0, 320_000.0), "length_m": (60.0, 400.0), "beam_m": (10.0, 65.0), "speed_kn": (5.0, 26.0),
    "wave_height_m": (0.0, 14.0), "wave_period_s": (2.0, 20.0), "wind_speed_ms": (0.0, 40.0),
    "wind_gust_ms": (0.0, 55.0), "current_speed_ms": (0.0, 3.0), "visibility_m": (50.0, 50_000.0),
}

# (name, monotonic direction). +1: prediction never falls as the feature rises. -1: never rises.
RISK_FEATURES = (
    ("wave_height_m", 1), ("wave_height_over_length", 1), ("wave_steepness", 1), ("wave_period_s", 0),
    ("wave_encounter_cos", 0), ("wave_encounter_abs_sin", 0), ("wind_speed_ms", 1), ("gust_ms", 1),
    ("wind_encounter_cos", 0), ("visibility_m", -1), ("current_speed_ms", 1), ("cross_current_ms", 1),
    ("security_level", 1), ("in_restricted_passage", 1), ("length_m", 0), ("dwt_t", 0), ("load_factor", 0),
    ("speed_kn", 0), ("missing_inputs", 0),
)
FUEL_FEATURES = (
    ("wave_height_m", 1), ("head_sea_h2", 1), ("wave_encounter_cos", 0), ("wave_period_s", 0), ("headwind_ms", 1),
    ("crosswind_ms", 0), ("load_factor", 1), ("speed_kn", 0), ("speed_ratio", 0), ("cube_law_tpd", 0),
    ("length_m", 0), ("beam_m", 0), ("dwt_t", 0), ("vessel_type", 0), ("missing_inputs", 0),
)

RISK_CORE = ("wave_height_m", "wind_speed_ms", "visibility_m", "security_level")
FUEL_CORE = ("wave_height_m", "wave_direction_deg", "wind_speed_ms", "wind_direction_deg", "load_factor")
_COUNTED = WEATHER_COLUMNS + ("security_level", "in_restricted_passage", "length_m", "load_factor")

Raw = dict[str, np.ndarray]


def names(spec) -> list[str]:
    return [n for n, _ in spec]


def constraints(spec) -> list[int]:
    return [c for _, c in spec]


def encounter_deg(direction_from_deg, heading_deg):
    """Angle 0-180 between the heading and the direction wind or waves come from. 0 is dead ahead."""
    return np.abs((np.asarray(direction_from_deg) - heading_deg + 180.0) % 360.0 - 180.0)


def along_track_current_ms(raw: Raw) -> np.ndarray:
    """Current component along the heading; positive pushes the vessel forward. NaN when unknown."""
    return raw["current_speed_ms"] * np.cos(np.radians(raw["current_direction_deg"] - raw["heading_deg"]))


def effective_gust(raw: Raw) -> np.ndarray:
    """A reported gust below the mean wind is not physical, so the mean wind is the lower limit."""
    gust, wind = raw["wind_gust_ms"], raw["wind_speed_ms"]
    return np.where(np.isnan(gust), np.nan, np.fmax(gust, wind))


def clamp_to_training_range(raw: Raw) -> tuple[Raw, dict[str, int]]:
    """Clamp to the trained range; also returns how many segments were clamped for each variable."""
    out, clamped = dict(raw), {}
    for column, (lo, hi) in TRAINING_RANGE.items():
        values = raw[column]
        outside = int(np.count_nonzero((values < lo) | (values > hi)))
        if outside:
            clamped[column] = outside
            out[column] = np.clip(values, lo, hi)
    return out, clamped


def missing_inputs(raw: Raw) -> np.ndarray:
    return np.sum([np.isnan(raw[c]) for c in _COUNTED], axis=0).astype(float)


def missing_stratum(raw: Raw, core: tuple[str, ...]) -> np.ndarray:
    """0 when every core input is present, 1 when some are missing, 2 when all are missing."""
    n = np.sum([np.isnan(raw[c]) for c in core], axis=0)
    return np.where(n == 0, 0, np.where(n == len(core), 2, 1))


def cube_law_tpd(raw: Raw) -> np.ndarray:
    """Calm-water baseline used across the product: daily fuel = reference x (speed / reference speed)^3."""
    return raw["ref_consumption_tpd"] * (raw["speed_kn"] / raw["ref_speed_kn"]) ** 3


def segment_hours(raw: Raw, along_ms: np.ndarray | None = None) -> np.ndarray:
    """Hours per segment; speed_kn is speed through water. Without current data no correction is applied."""
    along = along_track_current_ms(raw) if along_ms is None else along_ms
    sog = raw["speed_kn"] + np.nan_to_num(along, nan=0.0) * KN_PER_MS
    return raw["distance_nm"] / np.maximum(sog, MIN_SOG_KN)


def _common(raw: Raw) -> dict[str, np.ndarray]:
    wave = np.radians(encounter_deg(raw["wave_direction_deg"], raw["heading_deg"]))
    wind = np.radians(encounter_deg(raw["wind_direction_deg"], raw["heading_deg"]))
    return {"wave_encounter_cos": np.cos(wave), "wave_encounter_abs_sin": np.abs(np.sin(wave)),
            "wind_encounter_cos": np.cos(wind), "headwind_ms": raw["wind_speed_ms"] * np.cos(wind),
            "crosswind_ms": raw["wind_speed_ms"] * np.abs(np.sin(wind)), "missing_inputs": missing_inputs(raw)}


def _stack(spec, raw: Raw, derived: dict[str, np.ndarray]) -> np.ndarray:
    return np.column_stack([derived[n] if n in derived else raw[n] for n in names(spec)]).astype(float)


def risk_matrix(raw: Raw) -> np.ndarray:
    raw, _ = clamp_to_training_range(raw)
    d = _common(raw)
    hs = raw["wave_height_m"]
    d["wave_height_over_length"] = hs / raw["length_m"]
    d["wave_steepness"] = hs / (G * raw["wave_period_s"] ** 2 / (2 * np.pi))   # deep-water wavelength
    d["gust_ms"] = effective_gust(raw)
    d["cross_current_ms"] = raw["current_speed_ms"] * np.abs(
        np.sin(np.radians(raw["current_direction_deg"] - raw["heading_deg"])))
    return _stack(RISK_FEATURES, raw, d)


def fuel_matrix(raw: Raw) -> np.ndarray:
    raw, _ = clamp_to_training_range(raw)
    d = _common(raw)
    d["head_sea_h2"] = raw["wave_height_m"] ** 2 * (1 + d["wave_encounter_cos"]) / 2
    d["speed_ratio"] = raw["speed_kn"] / raw["ref_speed_kn"]
    d["cube_law_tpd"] = cube_law_tpd(raw)
    return _stack(FUEL_FEATURES, raw, d)
