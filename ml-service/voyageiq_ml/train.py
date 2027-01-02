"""Train, calibrate, evaluate and write both models: python -m voyageiq_ml.train

Deterministic: fixed seeds, fixed iteration counts, no early stopping. `prediction_digest` in the manifest is the same
on every run with the same package versions. File checksums differ, because skops stores object ids and timestamps.
"""
from __future__ import annotations

import os

os.environ.setdefault("OMP_NUM_THREADS", "4")   # must be set before numpy and scikit-learn load

import argparse  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import platform  # noqa: E402
import time  # noqa: E402
from datetime import datetime, timezone  # noqa: E402
from pathlib import Path  # noqa: E402

import numpy as np  # noqa: E402
import sklearn  # noqa: E402
from sklearn.ensemble import HistGradientBoostingRegressor  # noqa: E402
from sklearn.impute import SimpleImputer  # noqa: E402
from sklearn.linear_model import Ridge  # noqa: E402
from sklearn.pipeline import make_pipeline  # noqa: E402
from sklearn.preprocessing import StandardScaler  # noqa: E402

from . import __version__, card, features as f  # noqa: E402
from .artifacts import DEFAULT_DIR, save_estimators  # noqa: E402
from .model import FuelModel, RiskModel, band_group, core_coverage, coverage_stratum  # noqa: E402
from .risk_scale import CLASSES, THRESHOLDS, aggregate_route  # noqa: E402
from .synthetic import GENERATOR_VERSION, Dataset, generate  # noqa: E402

SEED = 20260101
N_VESSELS = 2400
ALPHA = 0.10                        # 90 % intervals
STRATA = ("complete", "partial", "none")
BASE = dict(max_iter=160, learning_rate=0.08, max_leaf_nodes=24, min_samples_leaf=60, l2_regularization=1.0,
            early_stopping=False, random_state=SEED)


def _point(x, y, spec):
    return HistGradientBoostingRegressor(**BASE, monotonic_cst=f.constraints(spec)).fit(x, y)


def _quantile(x, y, q):
    # No monotonic constraints: scikit-learn does not keep them with this loss (see RiskModel).
    return HistGradientBoostingRegressor(**BASE, loss="quantile", quantile=q).fit(x, y)


def risk_bands(score, y, group) -> list[dict]:
    """5 % and 95 % quantiles of the outcome in equal-count score bins, made non-decreasing in the score."""
    bands = []
    for g in range(12):
        rows = group == g
        if rows.sum() < 200:             # too few examples: use every segment with at least one missing input
            rows = group > 0
        order = np.argsort(score[rows], kind="stable")
        bins = np.array_split(order, int(np.clip(rows.sum() // 200, 1, 30)))
        s, t = score[rows], y[rows]
        low = np.maximum.accumulate([np.quantile(t[b], ALPHA / 2) for b in bins])
        high = np.maximum.accumulate([np.quantile(t[b], 1 - ALPHA / 2) for b in bins])
        bands.append({"score": np.round([s[b].mean() for b in bins], 3).tolist(), "low": np.round(low, 3).tolist(),
                      "high": np.round(high, 3).tolist()})
    return bands


def conformal_offset(errors: np.ndarray) -> float:
    """Finite-sample conformal quantile of max(low - y, y - high): conformalized quantile regression (Romano et al. 2019)."""
    n = len(errors)
    return float(np.sort(errors)[min(n - 1, int(np.ceil((n + 1) * (1 - ALPHA))) - 1)])


def _offsets(errors, strata) -> list[float]:
    return [round(conformal_offset(errors[strata == s]), 5) for s in range(3)]


def _subset(raw: f.Raw, mask) -> f.Raw:
    return {k: v[mask] for k, v in raw.items()}


def _voyages(data: Dataset, mask):
    """Yields index arrays, one per voyage."""
    index = np.flatnonzero(mask)
    return np.split(index, np.flatnonzero(np.diff(data.voyage[index])) + 1)


def _regression(y, p) -> dict:
    residual = y - p
    return {"mae": round(float(np.mean(np.abs(residual))), 4), "rmse": round(float(np.sqrt(np.mean(residual ** 2))), 4),
            "bias": round(float(np.mean(p - y)), 4),
            "r2": round(float(1 - np.sum(residual ** 2) / np.sum((y - y.mean()) ** 2)), 4)}


def _interval(y, low, high, strata=None) -> dict:
    inside = (y >= low) & (y <= high)
    out = {"target": 1 - ALPHA, "coverage": round(float(inside.mean()), 4), "mean_width": round(float(np.mean(high - low)), 4)}
    if strata is not None:
        out["by_missing_data"] = {
            name: {"n": int(np.sum(strata == s)), "coverage": round(float(inside[strata == s].mean()), 4),
                   "mean_width": round(float(np.mean((high - low)[strata == s])), 4)}
            for s, name in enumerate(STRATA) if np.any(strata == s)}
    return out


def _classes(score):
    return np.searchsorted(THRESHOLDS, score, side="right")


def _ridge():
    return make_pipeline(SimpleImputer(strategy="median", add_indicator=True), StandardScaler(), Ridge(alpha=1.0))


def rule_baseline(raw: f.Raw) -> np.ndarray:
    """A simple watch-keeper's table: the worst of Douglas, Beaufort, visibility and security bands. Unknowns are skipped."""
    bands = np.stack([
        np.interp(raw["wave_height_m"], [0.5, 1.25, 2.5, 4, 6, 9, 14], [5, 12, 22, 38, 60, 80, 95]),
        np.interp(raw["wind_speed_ms"], [5.5, 10.8, 17.2, 24.5, 32.7], [5, 15, 35, 60, 90]),
        np.interp(raw["visibility_m"], [200, 1000, 4000, 10000], [40, 28, 12, 5]),
        np.interp(raw["security_level"], [0, 1, 2, 3, 4], [5, 12, 25, 42, 65])])
    return np.nanmax(np.vstack([bands, np.full((1, bands.shape[1]), 10.0)]), axis=0)


def _route_risk(model, data, mask, calibrated):
    rows = []
    for i in _voyages(data, mask):
        raw = _subset(data.observed, i)
        hours = f.segment_hours(raw)
        r = model.route(raw, *model.segments(raw), hours, calibrated=calibrated)
        true_hours = f.segment_hours(raw, raw["_true_along_ms"])
        rows.append((aggregate_route(data.risk[i], true_hours), r.value, r.low, r.high,
                     coverage_stratum(core_coverage(raw, f.RISK_CORE, raw["distance_nm"]))))
    return np.array(rows).T


def _route_fuel(model, data, mask, calibrated):
    rows = []
    for i in _voyages(data, mask):
        raw = _subset(data.observed, i)
        r = model.route(raw, *model.segments(raw), calibrated=calibrated)
        cube = f.cube_law_tpd(raw) / 24
        actual = np.sum(cube * data.fuel_multiplier[i] * f.segment_hours(raw, raw["_true_along_ms"]))
        rows.append((actual, r.value, r.low, r.high, coverage_stratum(core_coverage(raw, f.FUEL_CORE, raw["distance_nm"])),
                     np.sum(cube * f.segment_hours(raw))))
    return np.array(rows).T


def train_risk(data: Dataset, fit, cal, test) -> tuple[RiskModel, dict]:
    x = f.risk_matrix(data.observed)
    model = RiskModel({"point": _point(x[fit], data.risk[fit], f.RISK_FEATURES)}, {})
    raw_fit = _subset(data.observed, fit)
    model.calibration["bands"] = risk_bands(model.score(raw_fit, floor=False), data.risk[fit], band_group(raw_fit))
    raw_cal = _subset(data.observed, cal)
    low, high = model.raw_quantiles(raw_cal)
    y = data.risk[cal]
    model.calibration["segment_offsets"] = _offsets(np.maximum(low - y, y - high), f.missing_stratum(raw_cal, f.RISK_CORE))
    actual, _, lo, hi, strata = _route_risk(model, data, cal, calibrated=False)
    model.calibration["route_offsets"] = _offsets(np.maximum(lo - actual, actual - hi), strata)

    raw, y, natural = _subset(data.observed, test), data.risk[test], ~data.stress[test]
    score, low, high = model.segments(raw)
    model_only = model.score(raw, floor=False)
    ridge = _ridge().fit(x[fit], data.risk[fit])
    candidates = {"model": score, "model_without_floors": model_only, "mean_of_training_data":
                  np.full(len(y), data.risk[fit].mean()), "rule_table": rule_baseline(raw),
                  "ridge_regression": np.clip(ridge.predict(x[test]), 0, 100),
                  "noise_free_generator_with_perfect_inputs": data.risk_mean[test]}
    truth, predicted = _classes(y), _classes(score)
    strata_s = f.missing_stratum(raw, f.RISK_CORE)
    actual, value, lo, hi, strata = _route_risk(model, data, test, calibrated=True)
    return model, {
        "units": "risk points (0-100)",
        "segment": {k: _regression(y, v) for k, v in candidates.items()},
        "segment_natural_conditions_only": {k: _regression(y[natural], v[natural]) for k, v in candidates.items()},
        "segment_interval": _interval(y, low, high, f.missing_stratum(raw, f.RISK_CORE)),
        "segment_interval_natural_conditions_only": _interval(y[natural], low[natural], high[natural]),
        "classification": {
            "accuracy": round(float(np.mean(truth == predicted)), 4),
            "rule_table_accuracy": round(float(np.mean(truth == _classes(candidates["rule_table"]))), 4),
            "high_or_severe_recall": round(float(np.mean(predicted[truth >= 2] >= 2)), 4),
            "high_or_severe_recall_natural_conditions_only":
                round(float(np.mean(predicted[natural & (truth >= 2)] >= 2)), 4),
            "high_or_severe_recall_by_missing_data": {
                name: round(float(np.mean(predicted[(strata_s == k) & (truth >= 2)] >= 2)), 4)
                for k, name in enumerate(STRATA)},
            "high_or_severe_precision": round(float(np.mean(truth[predicted >= 2] >= 2)), 4),
            "confusion_rows_true_columns_predicted": {
                CLASSES[i]: [int(np.sum((truth == i) & (predicted == j))) for j in range(4)] for i in range(4)}},
        "route": _regression(actual, value), "route_interval": _interval(actual, lo, hi, strata)}


def train_fuel(data: Dataset, fit, cal, test) -> tuple[FuelModel, dict]:
    x, target = f.fuel_matrix(data.observed), np.log(data.fuel_multiplier)
    model = FuelModel({"point": _point(x[fit], target[fit], f.FUEL_FEATURES),
                       "low": _quantile(x[fit], target[fit], ALPHA / 2),
                       "high": _quantile(x[fit], target[fit], 1 - ALPHA / 2)}, {})
    strata = f.missing_stratum(data.observed, f.FUEL_CORE)
    low, high = (model.estimators[k].predict(x[cal]) for k in ("low", "high"))
    model.calibration["segment_offsets"] = _offsets(np.maximum(low - target[cal], target[cal] - high), strata[cal])
    actual, value, lo, hi, route_strata, _ = _route_fuel(model, data, cal, calibrated=False)
    model.calibration["route_offsets"] = _offsets(np.maximum(lo - actual, actual - hi) / value, route_strata)

    y, natural = data.fuel_multiplier[test], ~data.stress[test]
    point, low, high = (model.estimators[k].predict(x[test]) for k in ("point", "low", "high"))
    offset = np.array(model.calibration["segment_offsets"])[strata[test]]
    low, high = np.exp(np.minimum(low - offset, point)), np.exp(np.maximum(high + offset, point))
    ridge = _ridge().fit(x[fit], target[fit])
    candidates = {"model": np.exp(point), "cube_law": np.ones(len(y)),
                  "cube_law_times_training_mean": np.full(len(y), data.fuel_multiplier[fit].mean()),
                  "cube_law_times_ridge_regression": np.exp(np.clip(ridge.predict(x[test]), -1, 1.7))}
    actual, value, lo, hi, route_strata, cube = _route_fuel(model, data, test, calibrated=True)

    def mape(p):
        return round(float(np.mean(np.abs(p - actual) / actual)), 4)
    mean_multiplier = float(data.fuel_multiplier[fit].mean())
    return model, {
        "units": "multiplier over the cube law (segment), relative error of tonnes (route)",
        "segment": {k: _regression(y, v) for k, v in candidates.items()},
        "segment_natural_conditions_only": {k: _regression(y[natural], v[natural]) for k, v in candidates.items()},
        "segment_interval": _interval(y, low, high, strata[test]),
        "segment_interval_natural_conditions_only": _interval(y[natural], low[natural], high[natural]),
        "route_total_fuel_mape": {"model": mape(value), "cube_law": mape(cube),
                                  "cube_law_times_training_mean": mape(cube * mean_multiplier)},
        "route_interval_relative_to_actual": _interval(np.ones(len(actual)), lo / actual, hi / actual, route_strata)}


def split_by_vessel(data: Dataset):
    """60/20/20 by vessel, so no ship and no voyage appears in two sets."""
    order = np.random.default_rng(SEED + 1).permutation(int(data.vessel.max()) + 1)
    a, b = int(.6 * len(order)), int(.8 * len(order))
    return tuple(np.isin(data.vessel, part) for part in (order[:a], order[a:b], order[b:]))


def run(n_vessels: int = N_VESSELS):
    data = generate(n_vessels, SEED)
    fit, cal, test = split_by_vessel(data)
    risk, risk_metrics = train_risk(data, fit, cal, test)
    fuel, fuel_metrics = train_fuel(data, fit, cal, test)
    rows = {name: {"vessels": len(np.unique(data.vessel[m])), "voyages": len(np.unique(data.voyage[m])),
                   "segments": int(m.sum())} for name, m in (("train", fit), ("calibration", cal), ("test", test))}
    probe = _subset(data.observed, np.flatnonzero(test)[:5000])
    parts = [np.round(a, 6) + 0.0 for a in (*risk.segments(probe), *fuel.segments(probe))]
    digest = hashlib.sha256(np.stack(parts).astype("<f8").tobytes()).hexdigest()
    return risk, fuel, risk_metrics, fuel_metrics, rows, digest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, default=DEFAULT_DIR, help="directory for the model files")
    parser.add_argument("--card", type=Path, default=DEFAULT_DIR.parent / "docs" / "MODEL_CARD.md")
    parser.add_argument("--vessels", type=int, default=N_VESSELS, help="synthetic vessels to generate")
    args = parser.parse_args()
    started = time.perf_counter()
    risk, fuel, risk_metrics, fuel_metrics, rows, digest = run(args.vessels)
    args.output.mkdir(parents=True, exist_ok=True)
    args.card.parent.mkdir(parents=True, exist_ok=True)
    manifest = {
        "service_version": __version__, "trained_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generator": GENERATOR_VERSION, "seed": SEED, "python": platform.python_version(),
        "scikit_learn": sklearn.__version__, "numpy": np.__version__, "prediction_digest": digest,
        "models": {name: {**save_estimators(m.estimators, args.output / f"{name}.skops"), "version": card.MODEL_VERSION,
                          "calibration": m.calibration} for name, m in (("risk", risk), ("fuel", fuel))}}
    cards = card.build(manifest, {"risk": risk_metrics, "fuel": fuel_metrics}, rows, BASE)
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (args.output / "model_card.json").write_text(json.dumps(cards, indent=2) + "\n")
    args.card.write_text(card.to_markdown(cards))
    print(json.dumps({"seconds": round(time.perf_counter() - started, 1), "digest": digest, "rows": rows,
                      "risk": risk_metrics, "fuel": fuel_metrics, "calibration":
                      {k: {n: o for n, o in v["calibration"].items() if n != "bands"}
                       for k, v in manifest["models"].items()}}, indent=1))


if __name__ == "__main__":
    main()
