"""Phase 2 provider semantics, tested against recorded-shape responses via httpx.MockTransport
(tests the adapter's parsing/failure handling; no data is presented to users from these fixtures)."""
from datetime import datetime, timedelta, timezone

import httpx

from app.environment.providers.open_meteo import OpenMeteoProvider
from app.environment.sampling import sample_route
from app.environment.service import EnvironmentService

T0 = datetime(2026, 12, 12, 0, 0, tzinfo=timezone.utc)


def _hours(n):
    return [(T0 + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(n)]


def _marine_handler(request: httpx.Request):
    n = len(request.url.params["latitude"].split(","))
    loc = {"hourly": {"time": _hours(48), "wave_height": [1.5] * 24 + [None] * 24,
                      "ocean_current_velocity": [3.6] * 48}}
    return httpx.Response(200, json=[loc] * n if n > 1 else loc)


def test_sampler_monotonic_times():
    s = sample_route([(0, 0), (10, 0)], T0, speed_kn=12, step_km=100)
    assert s[0].distance_from_start_km == 0 and abs(s[-1].distance_from_start_km - 1113.2) < 2
    assert all(a.eta < b.eta for a, b in zip(s, s[1:]))


def test_not_configured_never_zero():
    p = OpenMeteoProvider(mode="disabled", client=httpx.Client(transport=httpx.MockTransport(_marine_handler)))
    vals = p.fetch(sample_route([(0, 0), (1, 0)], T0, 10), ["wave_height"])
    assert vals and all(v.value is None and v.quality == "not_configured" for v in vals)


def test_commercial_requires_key():
    assert not OpenMeteoProvider(mode="commercial", api_key="").configured


def test_parsing_units_nulls_and_horizon():
    p = OpenMeteoProvider(mode="non_commercial", client=httpx.Client(transport=httpx.MockTransport(_marine_handler)))
    # 12 kn ≈ 22 km/h: samples cross into the null half (h>=24) and beyond the 48 h horizon
    samples = sample_route([(0, 0), (12, 0)], T0, speed_kn=12, step_km=200)
    vals = p.fetch(samples, ["wave_height", "current_speed"])
    first_cur = [v for v in vals if v.variable == "current_speed"][0]
    assert first_cur.quality == "ok" and abs(first_cur.value - 1.0) < 1e-6          # 3.6 km/h → 1 m/s
    wh = [v for v in vals if v.variable == "wave_height"]
    assert wh[0].value == 1.5
    assert any(v.quality == "missing" and v.value is None for v in wh)
    assert all(v.value is None for v in vals if v.quality != "ok")


def test_provider_failure_marks_error_after_retries():
    calls = {"n": 0}

    def boom(request):
        calls["n"] += 1
        return httpx.Response(503)
    p = OpenMeteoProvider(mode="non_commercial", retries=1,
                          client=httpx.Client(transport=httpx.MockTransport(boom)))
    vals = EnvironmentService(p).route_conditions([(0, 0), (1, 0)], T0, 10, ["wave_height"])
    assert calls["n"] == 2
    assert vals["summary"]["wave_height"]["coverage"] == 0.0
    assert all(v["quality"] == "error" and v["value"] is None for v in vals["values"])


def test_gusts_and_visibility_are_fetched_from_the_forecast_api():
    def handler(request: httpx.Request):
        assert "wind_gusts_10m,visibility" == request.url.params["hourly"]
        return httpx.Response(200, json={"hourly": {"time": _hours(24), "wind_gusts_10m": [14.2] * 24,
                                                    "visibility": [None] * 24}})

    p = OpenMeteoProvider(mode="non_commercial", client=httpx.Client(transport=httpx.MockTransport(handler)))
    vals = p.fetch(sample_route([(0, 0), (0.1, 0)], T0, 12)[:1], ["wind_gusts_10m", "visibility"])
    got = {v.variable: v for v in vals}
    assert got["wind_gusts_10m"].value == 14.2 and got["wind_gusts_10m"].units == "m/s"
    assert got["visibility"].value is None and got["visibility"].quality == "missing"
