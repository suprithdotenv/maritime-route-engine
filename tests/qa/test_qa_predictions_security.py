"""QA priority 7 (prediction sanity) and the non-HTTP part of 8 (secrets handling)."""
import logging
from datetime import datetime, timezone

import httpx
import pytest

from app.environment.models import RouteSample
from app.environment.providers.open_meteo import OpenMeteoProvider
from app.predictions.baselines import CO2_FACTORS, estimate_eta, estimate_fuel

DEP = datetime(2027, 1, 1, tzinfo=timezone.utc)
SECRET = "QA-SECRET-KEY-0123456789"


# ------------------------------------------------------------------------------------------ predictions
def test_eta_units_and_no_fabricated_interval():
    dur, arr = estimate_eta(185.2, 10.0, DEP)                          # 100 nm at 10 kn = 10 h
    assert dur.value == 10.0 and dur.units == "h"
    assert dur.low is None and dur.high is None and dur.coverage is None
    assert any("Departure 2027-01-01T00:00:00+00:00; ETA 2027-01-01T10:00:00+00:00" in a for a in arr.assumptions)


def _cond(direction_deg, speed_ms, quality="ok"):
    samples = [{"index": i, "lon": float(i), "lat": 0.0, "distance_from_start_km": 111.32 * i} for i in range(3)]
    values = [v for i in range(3) for v in (
        {"sample_index": i, "variable": "current_speed", "value": speed_ms, "quality": quality},
        {"sample_index": i, "variable": "current_direction", "value": direction_deg, "quality": quality})]
    return {"samples": samples, "values": values}


def test_current_correction_direction_units_and_range():
    base, _ = estimate_eta(222.64, 10.0, DEP)
    fair, _ = estimate_eta(222.64, 10.0, DEP, _cond(90.0, 1.0))      # flowing east (towards), course east
    foul, _ = estimate_eta(222.64, 10.0, DEP, _cond(270.0, 1.0))
    stw = 10 * 1.852
    assert fair.value == pytest.approx(222.64 / (stw + 3.6), abs=0.02)   # 1 m/s = 3.6 km/h
    assert foul.value == pytest.approx(222.64 / (stw - 3.6), abs=0.02)
    assert fair.value < base.value < foul.value
    for e in (fair, foul):
        assert e.low <= e.value <= e.high and e.coverage == 1.0
        assert e.method == "distance_over_sog_current_corrected"
    missing, _ = estimate_eta(222.64, 10.0, DEP, _cond(90.0, 1.0, quality="missing"))
    assert missing.value == base.value and missing.low is None and missing.coverage == 0.0


def test_eta_abstains_when_vessel_cannot_make_headway():
    dur, _ = estimate_eta(222.64, 2.0, DEP, _cond(270.0, 2.0))       # 3.7 km/h STW vs 7.2 km/h head current
    assert dur.abstained or dur.value is None


def test_fuel_cube_law_abstention_and_co2():
    f, c = estimate_fuel(24.0, 12.0, 12.0, 30.0, "hfo")
    assert f.value == 30.0 and f.units == "t" and f.low is None and f.high is None
    assert c.value == pytest.approx(30.0 * CO2_FACTORS["HFO"], abs=0.01)
    f2, _ = estimate_fuel(24.0, 6.0, 12.0, 30.0)                      # ratio 0.5 (inclusive)
    assert f2.value == pytest.approx(30.0 * 0.125)
    for args in ((24.0, 5.9, 12.0, 30.0), (24.0, 15.7, 12.0, 30.0), (24.0, 12.0, None, 30.0), (24.0, 12.0, 12.0, None)):
        f, c = estimate_fuel(*args)
        assert f.abstained and f.value is None and c.abstained and c.value is None and f.reason
    f, c = estimate_fuel(24.0, 12.0, 12.0, 30.0, "unobtainium")
    assert f.value == 30.0 and c.abstained


# ------------------------------------------------------------------------------------------ secrets
def _provider(handler):
    return OpenMeteoProvider(mode="commercial", api_key=SECRET,
                             client=httpx.Client(transport=httpx.MockTransport(handler)), retries=0)


SAMPLES = [RouteSample(0, 0.0, 0.0, 0.0, DEP)]


def test_api_key_not_in_results_status_or_errors():
    p = _provider(lambda req: httpx.Response(403, json={"reason": f"bad key {req.url}"}))
    vals = p.fetch(SAMPLES, ["wave_height"])
    assert vals[0].quality == "error"
    assert SECRET not in repr([v.to_dict() for v in vals]) and SECRET not in repr(p.status().__dict__)
    assert OpenMeteoProvider(mode="commercial", api_key="").configured is False


def test_api_key_never_logged(caplog):
    caplog.set_level(logging.INFO)                                     # app/main.py: basicConfig(level=INFO)
    p = _provider(lambda req: httpx.Response(500))
    p.fetch(SAMPLES, ["wave_height"])
    assert SECRET not in caplog.text
