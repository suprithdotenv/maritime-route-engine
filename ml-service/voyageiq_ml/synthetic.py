"""SYNTHETIC voyage generator. No voyage-outcome dataset exists, so this is what the models learn from.

Every number below is either a published relation (cited) or an engineering assumption (marked ASSUMPTION). Nothing
here was fitted to or checked against observed voyages.

Published relations used
- Cube law and Admiralty coefficient: power = displacement^(2/3) * speed^3 / C (standard naval architecture).
- Added resistance in head waves: STAWAVE-1 form of ISO 15016:2015, R = rho g Hs^2 B sqrt(B / L_BWL) / 16.
  ASSUMPTIONS: L_BWL is 15 % of the length, and the formula is used beyond its stated limits (mild ship motions, waves
  within 45 degrees of the bow) with a direction factor.
- Aerodynamic drag: 0.5 rho C A V_rel^2 with a longitudinal coefficient of 0.8 (ASSUMPTION).
- Fully developed wind sea: Hs = 0.21 U^2 / g (Pierson and Moskowitz, 1964), applied here to the 10 m wind (ASSUMPTION).
- Wave steepness and deep-water wavelength: linear wave theory.
- Beaufort and Douglas scales only guide where the risk curves bend. The risk index itself is an ASSUMPTION: no
  standard defines a 0-100 voyage risk score.
Semi-empirical speed-loss methods (Townsin and Kwon, 1983) describe the same effect as a loss of speed at constant power.
Here speed is held and power rises, so their coefficients are not used.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .features import (G, KN_PER_MS, RAW_COLUMNS, TRAINING_RANGE, VESSEL_TYPES, Raw, along_track_current_ms,
                       cube_law_tpd, effective_gust, encounter_deg)

GENERATOR_VERSION = "synthetic-voyages/1.0.0"
RHO_SEA, RHO_AIR = 1025.0, 1.225
SFOC_G_PER_KWH = 175.0         # ASSUMPTION: typical two-stroke main engine
PROPULSIVE_EFFICIENCY = 0.68   # ASSUMPTION

# ASSUMPTION: rough size relations per type: dwt range, length / dwt^(1/3), length / beam, service speed range,
# displacement / dwt, height of the area exposed to wind (m).
_TYPES = {
    "container": ((12e3, 220e3), 6.6, 7.0, (16, 23), 1.40, 30), "bulk_carrier": ((20e3, 210e3), 5.3, 6.4, (12, 15), 1.17, 17),
    "tanker": ((15e3, 310e3), 5.1, 5.9, (12, 15.5), 1.17, 18), "lng_carrier": ((60e3, 125e3), 6.4, 6.4, (16, 20), 1.40, 30),
    "general_cargo": ((3e3, 30e3), 6.0, 6.3, (11, 16), 1.35, 15), "ro_ro": ((6e3, 30e3), 7.3, 6.6, (16, 21), 1.90, 30),
    "passenger": ((2e3, 12e3), 12.0, 7.6, (17, 22), 3.50, 35), "other": ((1.5e3, 20e3), 6.2, 5.5, (10, 15), 1.40, 15),
}


@dataclass
class Dataset:
    observed: Raw               # what a user would have: measurement error and gaps
    risk: np.ndarray            # noisy risk outcome, 0-100
    risk_mean: np.ndarray       # the same without noise (the best any model could do with perfect inputs)
    fuel_multiplier: np.ndarray  # actual daily fuel / cube-law daily fuel
    voyage: np.ndarray
    vessel: np.ndarray
    stress: np.ndarray          # True for voyages with independently drawn, deliberately extreme conditions


def _sigmoid(x):
    return 1 / (1 + np.exp(-x))


def risk_index(raw: Raw) -> np.ndarray:
    """Noise-free risk, 0-1. Hazards combine as 1 - product(1 - hazard), so one severe hazard is enough.

    ASSUMPTION throughout: every curve and weight is an engineering judgement.
    """
    length, load = raw["length_m"], raw["load_factor"]
    hs, period = raw["wave_height_m"], raw["wave_period_s"]
    wave_angle = np.radians(encounter_deg(raw["wave_direction_deg"], raw["heading_deg"]))
    steepness = hs / (G * period ** 2 / (2 * np.pi))
    froude = raw["speed_kn"] / KN_PER_MS / np.sqrt(G * length)
    # Larger ships tolerate higher seas: 50 % hazard at 4.5 m for 100 m length and at 6.5 m for 300 m.
    limit = 3.5 + length / 100
    wave_effective = hs * (1 + 0.20 * np.abs(np.sin(wave_angle)) + 0.15 * np.clip(np.cos(wave_angle), 0, 1)
                           + 2.0 * np.clip(steepness, 0, 0.08)) * (1 + 0.5 * np.clip(froude - 0.18, 0, 0.2))
    wave_effective = wave_effective * (1 + 0.08 * (1 - load))
    wave = (wave_effective / limit) ** 2.5
    wave = wave / (1 + wave)
    # 50 % hazard at 25 m/s, the lower edge of Beaufort 10.
    wind = (np.maximum(raw["wind_speed_ms"], 0.75 * effective_gust(raw)) / 25) ** 3
    wind = wind / (1 + wind)
    restricted = raw["in_restricted_passage"]
    # Fog is visibility below 1000 m. Poor visibility matters more in a restricted passage.
    visibility = (0.35 + 0.20 * restricted) / (1 + (raw["visibility_m"] / 1200) ** 1.5)
    cross = raw["current_speed_ms"] * np.abs(np.sin(np.radians(raw["current_direction_deg"] - raw["heading_deg"])))
    current = np.clip((0.02 + 0.05 * restricted) * raw["current_speed_ms"] + (0.02 + 0.05 * restricted) * cross, 0, 0.5)
    security = np.array([0.0, 0.07, 0.18, 0.38, 0.62])[raw["security_level"].astype(int)]
    safe = (1 - 0.03) * (1 - 0.05 * restricted)
    for hazard in (wave, wind, visibility, current, security):
        safe = safe * (1 - hazard)
    return 1 - safe


def fuel_multiplier(raw: Raw, windage_height: np.ndarray, exponent: np.ndarray) -> np.ndarray:
    """Daily fuel relative to the cube law, when the vessel holds its speed through water."""
    v = raw["speed_kn"] / KN_PER_MS
    beam, length = raw["beam_m"], raw["length_m"]
    wave_angle = np.radians(encounter_deg(raw["wave_direction_deg"], raw["heading_deg"]))
    wind_angle = np.radians(encounter_deg(raw["wind_direction_deg"], raw["heading_deg"]))
    # ASSUMPTION: full effect in head seas, 45 % on the beam, 10 % from astern; saturates in very high waves.
    direction = 0.45 + 0.45 * np.cos(wave_angle) + 0.10 * np.cos(wave_angle) ** 2
    hs_eff = raw["wave_height_m"] / (1 + raw["wave_height_m"] / 20)
    r_wave = RHO_SEA * G * hs_eff ** 2 * beam * np.sqrt(beam / (0.15 * length)) / 16 * np.clip(direction, 0.1, 1)
    along, across = v + raw["wind_speed_ms"] * np.cos(wind_angle), raw["wind_speed_ms"] * np.sin(wind_angle)
    drag = 0.5 * RHO_AIR * 0.8 * beam * windage_height
    r_wind = drag * (along * np.hypot(along, across) - v ** 2)
    power = cube_law_tpd(raw) * 1e6 / 24 / SFOC_G_PER_KWH * 1000          # W
    added = (r_wave + r_wind) * v / PROPULSIVE_EFFICIENCY / power
    # ASSUMPTION: the reference point is at full load; ballast keeps displacement above half of the full value.
    calm = np.maximum(0.5, 0.2 + 0.8 * raw["load_factor"]) ** (2 / 3)
    speed_deviation = (raw["speed_kn"] / raw["ref_speed_kn"]) ** (exponent - 3)
    return np.clip(calm * speed_deviation + added, 0.45, 5.0)


def _ar1(rng, n, rho):
    e, out = rng.normal(size=n), np.empty(n)
    out[0] = e[0]
    for i in range(1, n):
        out[i] = rho * out[i - 1] + np.sqrt(1 - rho ** 2) * e[i]
    return out


def _vessel(rng) -> dict:
    name = VESSEL_TYPES[rng.choice(8, p=[.22, .24, .2, .08, .12, .06, .03, .05])]
    (lo, hi), k_len, l_b, (v_lo, v_hi), disp, height = _TYPES[name]
    dwt = float(np.exp(rng.uniform(np.log(lo), np.log(hi))))
    length = float(np.clip(k_len * dwt ** (1 / 3) * rng.normal(1, .05), 62, 398))
    ref_speed = rng.uniform(v_lo, v_hi)
    admiralty = rng.uniform(480, 680)     # ASSUMPTION, kW / tonne / knot units
    tpd = (disp * dwt) ** (2 / 3) * ref_speed ** 3 / admiralty * SFOC_G_PER_KWH * 24 / 1e6
    return {"vessel_type": VESSEL_TYPES.index(name), "dwt_t": dwt, "length_m": length,
            "beam_m": float(np.clip(length / (l_b * rng.normal(1, .05)), 10.5, 64)), "ref_speed_kn": ref_speed,
            "ref_consumption_tpd": tpd, "height": height * rng.normal(1, .1), "exponent": rng.normal(3.1, .2),
            "fouling": 1 + abs(rng.normal(0, .08))}


def _natural_conditions(rng, n) -> dict[str, np.ndarray]:
    """Weather that evolves along the voyage, with wind, sea, gusts and visibility correlated."""
    storminess = rng.normal(0, .5) + .6 * _ar1(rng, n, .9)
    wind = np.clip(7.5 * np.exp(.55 * storminess), .3, 38)
    development = np.clip(rng.uniform(.3, .9) + .05 * rng.normal(size=n), .2, 1)
    swell = np.clip(rng.gamma(2.5, .5) * np.exp(.2 * _ar1(rng, n, .95)), .1, 6)
    hs = np.clip(np.hypot(development * .21 * np.minimum(wind, 27) ** 2 / G, swell), .1, 13.5)
    period = np.clip(np.sqrt(2 * np.pi * hs / (G * np.clip(rng.normal(.03, .008, n), .008, .065))), 2.5, 19)
    wind_dir = rng.uniform(0, 360) + 35 * _ar1(rng, n, .9)
    fog = (_ar1(rng, n, .8) + rng.normal(0, .5) > 1.9) & (wind < 14)
    vis = np.where(fog, rng.uniform(80, 1500, n), 20_000 * np.exp(-wind / 30) * np.exp(rng.normal(0, .3, n)))
    return {"wind_speed_ms": wind, "wind_gust_ms": wind * rng.normal(1.35, .08, n).clip(1.05, 1.7), "wave_height_m": hs,
            "wave_period_s": period, "wind_direction_deg": wind_dir % 360,
            "wave_direction_deg": (wind_dir + rng.normal(0, 30)) % 360, "visibility_m": np.clip(vis, 60, 49_000),
            "current_speed_ms": np.clip(.25 * np.exp(.7 * (_ar1(rng, n, .8) + rng.normal(0, .4))), 0, 2.9),
            "current_direction_deg": (rng.uniform(0, 360) + 50 * _ar1(rng, n, .8)) % 360}


def _stress_conditions(rng, n) -> dict[str, np.ndarray]:
    """Independent draws over the full range, so the models also see rare and unusual combinations."""
    wind = rng.uniform(0, 39, n) * rng.uniform(.1, 1)
    return {"wind_speed_ms": wind, "wind_gust_ms": wind * rng.uniform(1.0, 1.4, n),
            "wave_height_m": rng.uniform(0, 13.8, n) * rng.uniform(.05, 1), "wave_period_s": rng.uniform(3, 19, n),
            "wind_direction_deg": rng.uniform(0, 360, n), "wave_direction_deg": rng.uniform(0, 360, n),
            "visibility_m": np.exp(rng.uniform(np.log(60), np.log(49_000), n)),
            "current_speed_ms": rng.uniform(0, 2.9, n), "current_direction_deg": rng.uniform(0, 360, n)}


def _security(rng, n) -> np.ndarray:
    level = np.zeros(n)
    if rng.random() < .45:
        start, size = rng.integers(0, n), rng.integers(1, max(2, n // 2) + 1)
        level[start:start + size] = rng.choice([1, 2, 3, 4], p=[.25, .3, .25, .2])
    return level


def _observe(rng, raw: Raw, stress: bool) -> Raw:
    """What the service would receive: forecast error, then gaps."""
    n = len(raw["speed_kn"])
    obs = {k: v.copy() for k, v in raw.items()}
    for column, sd in (("wave_height_m", .10), ("wave_period_s", .05), ("wind_speed_ms", .08), ("wind_gust_ms", .08),
                       ("current_speed_ms", .15), ("visibility_m", .15)):
        obs[column] = np.clip(obs[column] * np.exp(rng.normal(0, sd, n)), *TRAINING_RANGE[column])
    for column in ("wave_direction_deg", "wind_direction_deg", "current_direction_deg"):
        obs[column] = (obs[column] + rng.normal(0, 8, n)) % 360
    groups = (("wave_height_m", "wave_period_s", "wave_direction_deg"),
              ("wind_speed_ms", "wind_gust_ms", "wind_direction_deg"),
              ("current_speed_ms", "current_direction_deg"), ("visibility_m",))
    # Stress voyages always keep some weather: they must not shape the estimate for "no weather data at all".
    mode = rng.uniform(.10 if stress else 0, 1)
    if mode < .10:                       # no weather provider at all
        for group in groups:
            for column in group:
                obs[column][:] = np.nan
    elif mode < .60:                     # a provider without one variable group, plus isolated gaps
        for group, share in zip(groups, (.12, .12, .25, .35)):
            whole = rng.random() < share
            gap = np.full(n, True) if whole else rng.random(n) < .06
            for column in group:
                obs[column][gap] = np.nan
        for column in ("wind_gust_ms", "wave_period_s", "wave_direction_deg", "wind_direction_deg"):
            if rng.random() < .12:
                obs[column][:] = np.nan
    if rng.random() < (.6 if mode < .10 else .08):
        obs["security_level"][:] = np.nan
    if rng.random() < (.6 if mode < .10 else .08):
        obs["in_restricted_passage"][:] = np.nan
    for column in ("dwt_t", "length_m", "beam_m", "load_factor"):
        if rng.random() < (.5 if mode < .05 else .12):
            obs[column][:] = np.nan
    return obs


def generate(n_vessels: int, seed: int) -> Dataset:
    """About three voyages per vessel. Deterministic for a given seed and size."""
    rng = np.random.default_rng(seed)
    parts, voyage_id = [], 0
    for vessel_id in range(n_vessels):
        ship = _vessel(rng)
        for _ in range(int(rng.integers(2, 5))):
            n = int(rng.integers(6, 46))
            stress = rng.random() < .2
            raw = {c: np.full(n, float(ship[c])) for c in ("vessel_type", "dwt_t", "length_m", "beam_m", "ref_speed_kn",
                                                           "ref_consumption_tpd")}
            raw["load_factor"] = np.full(n, rng.uniform(0, 1) if rng.random() < .5 else rng.uniform(.7, 1))
            speed = np.clip(ship["ref_speed_kn"] * rng.uniform(.55, 1.15), 5.5, 25.5)
            raw["speed_kn"] = np.full(n, speed)
            raw["heading_deg"] = (rng.uniform(0, 360) + 40 * _ar1(rng, n, .9)) % 360
            raw["distance_nm"] = rng.uniform(5, 150, n)
            raw.update(_stress_conditions(rng, n) if stress else _natural_conditions(rng, n))
            raw["security_level"] = rng.integers(0, 5, n).astype(float) if stress else _security(rng, n)
            raw["in_restricted_passage"] = (rng.random(n) < (.3 if stress else .08)).astype(float)
            mean = risk_index(raw)
            logit = np.log(mean / (1 - mean))
            risk = _sigmoid(logit + rng.normal(0, .15) + rng.normal(0, .25, n))
            fuel = fuel_multiplier(raw, np.full(n, ship["height"]), np.full(n, ship["exponent"]))
            fuel = fuel * ship["fouling"] * np.exp(rng.normal(0, .02) + rng.normal(0, .04, n))
            obs = _observe(rng, raw, stress)
            # Time on the segment follows the true current, so exposure and fuel totals carry current error too.
            obs["_true_along_ms"] = along_track_current_ms(raw)
            parts.append((obs, 100 * risk, 100 * mean, fuel, np.full(n, voyage_id), np.full(n, vessel_id),
                          np.full(n, stress)))
            voyage_id += 1
    observed = {c: np.concatenate([p[0][c] for p in parts]) for c in RAW_COLUMNS + ("_true_along_ms",)}
    return Dataset(observed, *(np.concatenate([p[i] for p in parts]) for i in range(1, 7)))
