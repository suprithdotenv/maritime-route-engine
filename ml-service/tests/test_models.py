import numpy as np
import pytest

from voyageiq_ml import features as f, train
from voyageiq_ml.model import GROUPS
from voyageiq_ml.predict import predict
from voyageiq_ml.risk_scale import aggregate_route, classify
from voyageiq_ml.schemas import PredictRequest
from voyageiq_ml.synthetic import generate

from .helpers import CALM, MONSOON, VESSEL, request, segment


@pytest.fixture(scope="module")
def sample():
    """Varied synthetic segments, with natural gaps, from a seed never used in training."""
    data = generate(40, seed=777)
    index = np.random.default_rng(0).choice(len(data.risk), 400, replace=False)
    return {k: v[index] for k, v in data.observed.items()}


def one(bundle, **values):
    return predict(bundle, PredictRequest(**request([segment(**values)])))["routes"][0]


SWEEPS = {"wave_height_m": np.linspace(0, 20, 41), "wind_speed_ms": np.linspace(0, 50, 41),
          "wind_gust_ms": np.linspace(0, 60, 31), "security_level": np.arange(5.0), "current_speed_ms": np.linspace(0, 4, 21),
          "in_restricted_passage": np.arange(2.0), "visibility_m": np.geomspace(60_000, 20, 41)}


@pytest.mark.parametrize("name", SWEEPS)
def test_risk_never_falls_as_a_hazard_grows(bundle, sample, name):
    previous = None
    for value in SWEEPS[name]:
        current = bundle.risk.segments({**sample, name: np.full(len(sample[name]), value)})
        for which, series in enumerate(current):                     # score, low and high
            if previous is not None:
                assert np.all(series >= previous[which] - 1e-9), (name, value, which)
        previous = current


def test_fuel_never_falls_as_waves_grow(bundle, sample):
    values = [bundle.fuel.multiplier({**sample, "wave_height_m": np.full(400, h)}) for h in np.linspace(0, 14, 29)]
    assert np.all(np.diff(values, axis=0) >= -1e-9)
    assert np.mean(values[-1] / values[0]) > 1.3


@pytest.mark.parametrize("conditions", [CALM, MONSOON, {}])
def test_security_level_4_alone_is_at_least_high(bundle, conditions):
    risk = one(bundle, **{**conditions, "security_level": 4})["risk"]
    assert risk["classification"] in ("HIGH", "SEVERE") and risk["low"] >= 50
    assert risk["segments"][0]["classification"] in ("HIGH", "SEVERE")
    levels = [one(bundle, **{**conditions, "security_level": k})["risk"]["score"] for k in range(5)]
    assert levels == sorted(levels) and levels[4] - levels[0] > 10


def test_security_floor_holds_everywhere(bundle, sample):
    score, low, _ = bundle.risk.segments({**sample, "security_level": np.full(400, 4.0)})
    assert score.min() >= 55 and low.min() >= 50


@pytest.mark.parametrize("gap", [("wave_height_m", "wave_period_s", "wave_direction_deg"), f.WEATHER_COLUMNS])
def test_missing_data_widens_intervals_and_is_not_zero(bundle, gap):
    known, unknown = one(bundle, **CALM), one(bundle, **{**CALM, **dict.fromkeys(gap)})
    zero = one(bundle, **{**CALM, "wave_height_m": 0, "wind_speed_ms": 0, "wind_gust_ms": 0})
    for part, low, high in (("risk", "low", "high"), ("fuel", "low_t", "high_t")):
        assert unknown[part][high] - unknown[part][low] > 1.2 * (known[part][high] - known[part][low])
    assert unknown["risk"]["score"] > zero["risk"]["score"] and unknown["risk"]["high"] > zero["risk"]["high"] + 10
    assert unknown["warnings"] and not known["warnings"]
    assert unknown["data_coverage"] < known["data_coverage"] == 1


def test_missing_data_widens_intervals_on_average(bundle, sample):
    complete = {k: np.where(np.isnan(v), np.nanmedian(v), v) for k, v in sample.items()}
    _, low, high = bundle.risk.segments(complete)
    _, low_gap, high_gap = bundle.risk.segments({**complete, **{c: np.full(400, np.nan) for c in f.WEATHER_COLUMNS}})
    assert np.mean(high_gap - low_gap) > 1.5 * np.mean(high - low)


def test_unknown_weather_is_never_low(bundle):
    assert one(bundle)["risk"]["classification"] != "LOW"


def test_interval_contains_value(bundle, sample):
    for model in (bundle.risk, bundle.fuel):
        value, low, high = model.segments(sample)
        assert np.all(low <= value) and np.all(value <= high)


def test_contributions_add_up_and_match_ablation(bundle, sample):
    shap, calm = bundle.risk.contributions(sample)
    score = bundle.risk.score(sample)
    np.testing.assert_allclose(calm + shap.sum(axis=1), score, atol=1e-8)
    # One hazard on an otherwise calm segment: its contribution is the full change in the prediction.
    calm_case = {**CALM, "wave_direction_deg": 250, "current_direction_deg": 250, "wind_direction_deg": 250}
    s = one(bundle, **{**calm_case, "security_level": 3})["risk"]["segments"][0]
    base = one(bundle, **calm_case)["risk"]["segments"][0]
    parts = {c["feature"]: c["contribution"] for c in s["contributions"]}
    assert parts["security_level"] == pytest.approx(s["score"] - base["score"], abs=0.02)
    assert parts["wave_height_m"] == 0


def test_contribution_labels(bundle):
    s = one(bundle, **{**MONSOON, "visibility_m": None})["risk"]["segments"][0]
    labels = {c["feature"]: c["label"] for c in s["contributions"]}
    assert set(labels) == {*GROUPS, "calm_reference"}
    assert labels["wave_height_m"] == "Wave height 4.8 m, head seas"
    assert labels["wind_speed_ms"].startswith("Wind 16.0 m/s (Beaufort 7)")
    assert labels["visibility_m"] == "Visibility unknown"
    assert s["contributions"][0]["feature"] == "wave_height_m"
    assert sum(c["contribution"] for c in s["contributions"]) == pytest.approx(s["score"], abs=1e-6)


@pytest.mark.parametrize("score,expected", [(0, "LOW"), (24.99, "LOW"), (25, "MODERATE"), (49.99, "MODERATE"), (50, "HIGH"),
                                            (74.99, "HIGH"), (75, "SEVERE"), (100, "SEVERE")])
def test_classification_bounds(score, expected):
    assert classify(score) == expected


def test_aggregation_is_not_averaged_away():
    calm, hours = np.full(200, 5.0), np.full(200, 4.0)
    storm = calm.copy()
    storm[50] = 90
    short = hours.copy()
    short[50] = 0.5
    assert aggregate_route(calm, hours) == 5
    assert aggregate_route(storm, short) >= 90


def test_aggregation_grows_with_exposure_and_ignores_segment_cuts():
    one_hit = aggregate_route(np.array([10.0, 60.0]), np.array([50.0, 5.0]))
    longer = aggregate_route(np.array([10.0, 60.0]), np.array([50.0, 50.0]))
    split = aggregate_route(np.array([10.0, 60.0, 60.0]), np.array([50.0, 2.5, 2.5]))
    diluted = aggregate_route(np.array([10.0, 60.0]), np.array([500.0, 5.0]))
    assert 60 < one_hit < longer < 75
    assert split == pytest.approx(one_hit) and diluted == pytest.approx(one_hit)
    assert aggregate_route(np.full(500, 100.0), np.full(500, 10.0)) == 100


def test_short_severe_stretch_dominates_the_served_route(bundle):
    severe = {**MONSOON, "wave_height_m": 9, "wind_speed_ms": 28, "wind_gust_ms": 36}
    route = [segment(i, **CALM) for i in range(60)] + [segment(60, **{**severe, "distance_nm": 15})]
    risk = predict(bundle, PredictRequest(**request(route)))["routes"][0]["risk"]
    assert risk["classification"] == "SEVERE" and "(60)" in risk["explanation"][0]


def test_fuel_abstains_without_reference_or_outside_speed_range(bundle):
    for change, speed in (({"ref_consumption_tpd": None}, 14), ({"ref_speed_kn": None}, 14), ({}, 6), ({}, 20)):
        body = request([segment(**{**CALM, "speed_kn": speed})], vessel={**VESSEL, **change})
        out = predict(bundle, PredictRequest(**body))["routes"][0]
        assert out["fuel"]["value_t"] is None and out["fuel"]["method"] == "not_estimated"
        assert any("Fuel is not estimated" in w for w in out["warnings"])


def test_fuel_is_close_to_the_cube_law_in_calm_water(bundle):
    out = one(bundle, **{**CALM, "distance_nm": 336, "current_speed_ms": 0})["fuel"]
    assert out["value_t"] == pytest.approx(33, rel=0.15)
    assert one(bundle, **{**MONSOON, "distance_nm": 336})["fuel"]["value_t"] > 1.3 * out["value_t"]


def test_training_is_deterministic():
    a, b = train.run(120), train.run(120)
    assert a[-1] == b[-1] and a[2:4] == b[2:4]


def test_split_keeps_vessels_and_voyages_apart():
    data = generate(50, seed=3)
    parts = train.split_by_vessel(data)
    assert np.all(np.sum(parts, axis=0) == 1)
    for ids in (data.vessel, data.voyage):
        groups = [set(ids[p]) for p in parts]
        assert not (groups[0] & groups[1] or groups[0] & groups[2] or groups[1] & groups[2])


def test_recorded_metrics_beat_baselines_and_hold_coverage(bundle):
    risk, fuel = bundle.cards["risk"]["metrics"], bundle.cards["fuel"]["metrics"]
    for metrics in (risk, fuel):
        others = [v["mae"] for k, v in metrics["segment"].items() if not k.startswith(("model", "noise_free"))]
        assert metrics["segment"]["model"]["mae"] < min(others)
        assert 0.87 <= metrics["segment_interval"]["coverage"] <= 0.94
