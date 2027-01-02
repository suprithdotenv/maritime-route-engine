"""Geometry, conditions, areas, alert rules, HTTP retries."""
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from platform_api import areas, clients
from platform_api.clients import MlService, RouteEngine, Unavailable
from platform_api.common import ApiError, SlidingWindow, ip_key
from platform_api.conditions import coverage, map_conditions
from platform_api.db import Alert
from platform_api.geometry import Route, split_antimeridian
from platform_api.monitoring import State, evaluate, held_baseline, is_clear, observed, off_route

T = datetime(2027, 1, 2, tzinfo=timezone.utc)


def test_segments_cover_the_route_without_moving_vertices():
    r = Route([[0, 0], [0, 0], [10, 0], [10, 10]])
    segs = r.segments(120, 120)
    assert sum(s.distance_nm for s in segs) == pytest.approx(r.length_nm)
    assert segs[0].heading_deg == pytest.approx(90) and segs[-1].heading_deg == pytest.approx(0, abs=.01)
    assert any([10.0, 0.0] in s.coordinates for s in segs)
    assert all(a.coordinates[-1] == b.coordinates[0] for a, b in zip(segs, segs[1:]))
    assert len(r.segments(1, 20)) == 20
    with pytest.raises(ValueError):
        Route([[1, 1], [1, 1]])


def test_antimeridian():
    r = Route([[179, 0], [-179, 0]])
    assert r.length_nm == pytest.approx(120, abs=1)
    assert abs(r.point_at(r.length_nm / 2)[0]) == pytest.approx(180)
    along, off = r.project([-179.5, 0.5])
    assert along == pytest.approx(90, abs=1) and off == pytest.approx(30, abs=1)
    assert split_antimeridian([[179, 0], [-179, 2]]) == [[[179, 0], [180.0, 1.0]], [[-180.0, 1.0], [-179, 2]]]


def _answer(values, step_km=100, n=5):
    return {"samples": [{"index": i, "distance_from_start_km": i * step_km} for i in range(n)],
            "values": [{"sample_index": i, "variable": k, "value": v, "quality": q, "retrieved_at": T.isoformat()}
                       for i, k, v, q in values]}


def test_conditions_take_the_most_adverse_value_and_keep_gaps_null():
    segs = Route([[0, 0], [3.5, 0]]).segments(120, 120)        # two segments of about 105 nm
    got = map_conditions(segs, _answer([(0, "wave_height", 2, "ok"), (1, "wave_height", 5, "ok"),
                                        (1, "wave_period", 9, "ok"), (0, "visibility", 900, "ok"),
                                        (1, "visibility", 5000, "ok"), (1, "wind_speed_10m", 30, "missing")]), T)
    assert (got[0]["waveHeightM"], got[0]["wavePeriodS"], got[0]["visibilityM"]) == (5, 9, 900)
    assert got[0]["windSpeedMs"] is None and got[0]["status"] == "LIVE"
    assert got[1]["status"] == "UNAVAILABLE" and got[1]["waveHeightM"] is None
    assert coverage(segs, got) == pytest.approx(0.25)
    assert map_conditions(segs, _answer([(0, "wave_height", 2, "stale")]), T)[0]["status"] == "CACHED"
    assert map_conditions(segs, _answer([(0, "wave_height", 2, "ok")]), T + timedelta(minutes=5))[0]["status"] == "CACHED"


def test_areas_measure_the_length_inside_and_are_dated_reference_data():
    hits = areas.crossings([[[30, 31.5], [10, 36]], [[44.5, 12.1], [43.35, 12.6], [42.5, 13.8], [41, 16.5]]])
    assert {h["line"] for h in hits} == {1} and hits[0]["level"] == 3
    assert 0 < hits[0]["distanceNm"] < Route([[44.5, 12.1], [43.35, 12.6], [42.5, 13.8], [41, 16.5]]).length_nm
    assert all(a["status"] == "HISTORICAL" and a["approximate"] and a["publishedAt"] is None for a in areas.AREAS)


def state(**kw):
    return State(**{"wave_m": 2, "wind_ms": 8, "risk": 20, "risk_class": "LOW", "security": 0, "eta": T, **kw})


@pytest.mark.parametrize("change,kind,severity", [
    ({"wave_m": 6.5}, "WEATHER", "CRITICAL"), ({"wave_m": 3.5}, "WEATHER", "WARNING"),
    ({"wind_ms": 18}, "WEATHER", "WARNING"), ({"risk": 30}, "RISK", "WARNING"),
    ({"risk": 80, "risk_class": "SEVERE"}, "RISK", "CRITICAL"), ({"security": 3}, "SECURITY", "WARNING"),
    ({"security": 4}, "SECURITY", "CRITICAL"), ({"eta": T + timedelta(hours=6)}, "ETA", "WARNING"),
    ({"eta": T + timedelta(hours=24)}, "ETA", "CRITICAL"), ({"wave_m": None, "wind_ms": None}, "DATA", "WARNING")])
def test_alert_rules(change, kind, severity):
    assert [(f.type, f.severity) for f in evaluate(state(**change), state(), None, 6)] == [(kind, severity)]


def test_no_alert_below_thresholds():
    assert evaluate(state(wave_m=3.4, wind_ms=17, risk=29), state(), None, 6) == []
    assert evaluate(state(wave_m=4), state(wave_m=None), state(wave_m=2), 6)[0].type == "WEATHER"
    assert [f.type for f in evaluate(state(wave_m=None), state(), None, 6)] == ["DATA"]
    assert [len(off_route(x)) for x in (24, 25)] == [0, 1] and off_route(100)[0].severity == "CRITICAL"


@pytest.mark.parametrize("bad,still_open,gone", [
    ({"wave_m": 7}, [{"wave_m": None}, {"wave_m": 2, "wave_cover": 0.9}, {"wave_m": 5.9}], {"wave_m": 5}),
    ({"wind_ms": 20}, [{"wind_ms": None}, {"wind_ms": 5, "wind_cover": 0.9}, {"wind_ms": 17}], {"wave_m": None}),
    ({"wave_m": 7, "wind_ms": 20}, [{"wave_m": 7}, {"wind_ms": 20}], {}),
    ({"risk": 35}, [{"risk": None}, {"risk": 10, "wave_cover": 0.5}, {"risk": 28}], {"risk": 27}),
    ({"risk": 80, "risk_class": "SEVERE"}, [{"risk": None}, {"risk": 78, "risk_class": "SEVERE"}], {"risk": 60}),
    ({"wave_m": None}, [{"wave_m": None}], {"wave_m": 9})])
def test_an_alert_closes_only_on_evidence(bad, still_open, gone):
    clear = evaluate(state(**bad), state(), None, 6)[0].clear
    assert json.loads(json.dumps(clear)) == clear
    for s in still_open:
        assert not is_clear(clear, observed(state(**s), True, True)), s
    assert is_clear(clear, observed(state(**gone), True, True))


def test_delay_and_security_alerts_need_a_fresh_report_to_close():
    eta = evaluate(state(eta=T + timedelta(hours=30)), state(), None, 6)[0].clear
    level = evaluate(state(security=3), state(), None, 6)[0].clear
    assert is_clear(eta, observed(state(), True, True)) and is_clear(level, observed(state(), True, False))
    assert not is_clear(eta, observed(state(), True, False))        # stopped or no speed given
    assert not is_clear(eta, observed(state(), False, True)) and not is_clear(level, observed(state(), False, True))
    assert not is_clear(None, {}) and not is_clear(eta, {})


def _engine(monkeypatch, *answers):
    queue, waits = list(answers), []

    def handle(_):
        a = queue.pop(0)
        if isinstance(a, Exception):
            raise a
        return a
    monkeypatch.setattr(clients.time, "sleep", waits.append)
    return RouteEngine("http://e", httpx.MockTransport(handle)), waits, queue


OK = {"status": "ok", "candidates": [{"id": "x"}]}


def test_busy_answers_and_refused_connections_are_retried(monkeypatch):
    e, waits, _ = _engine(monkeypatch, httpx.Response(503, headers={"Retry-After": "4"}), httpx.ConnectError("x"),
                          httpx.Response(200, json=OK))
    assert e.candidates([0, 0], [1, 1], None) == OK and waits == [4, 1]


@pytest.mark.parametrize("answers,status,code", [
    ([httpx.Response(429, headers={"Retry-After": "60"})], 503, "ROUTE_ENGINE_BUSY"),
    ([httpx.Response(503, json={"error": {"code": "X"}})], 503, "ROUTE_ENGINE_UNAVAILABLE"),
    ([httpx.ReadTimeout("x")], 503, "ROUTE_ENGINE_UNAVAILABLE"),
    ([httpx.Response(200, text="<html>")], 503, "ROUTE_ENGINE_UNAVAILABLE"),
    ([httpx.Response(422, json={"error": {"code": "ON_LAND", "message": "On land."}})], 400, "VALIDATION_ERROR"),
    ([httpx.Response(200, json={"status": "no_route", "candidates": []})], 422, "NO_FEASIBLE_ROUTE")])
def test_engine_errors_are_translated_without_retry(monkeypatch, answers, status, code):
    e, waits, left = _engine(monkeypatch, *answers)
    with pytest.raises(ApiError) as x:
        e.candidates([0, 0], [1, 1], None)
    assert (x.value.status, x.value.code, waits, left) == (status, code, [], [])


def test_ml_garbage_is_unavailable():
    for r in (httpx.Response(200, text="no"), httpx.Response(200, json=[1]), httpx.Response(500, json={})):
        with pytest.raises(Unavailable):
            MlService("http://m", httpx.MockTransport(lambda _, r=r: r)).predict({})


def test_limits():
    w = SlidingWindow(2, 60)
    w.check("a", "m"), w.check("a", "m"), w.check("b", "m")
    with pytest.raises(ApiError) as x:
        w.check("a", "m")
    assert x.value.status == 429 and 0 < x.value.retry_after <= 61
    assert ip_key("2001:db8::1") == ip_key("2001:db8::ffff") != ip_key("2001:db8:0:1::1")
    assert ip_key("::ffff:1.2.3.4") == ip_key("1.2.3.4") == "1.2.3.4"


def test_a_slowly_rising_sea_is_measured_from_the_first_alert():
    clear = evaluate(state(wave_m=6), state(wave_m=None), state(wave_m=3), None)[0].clear
    alert = Alert(type="WEATHER", clear=clear)
    f = evaluate(state(wave_m=8.9), state(wave_m=None), held_baseline([alert], state(wave_m=6), T), None)[0]
    assert f.magnitude == pytest.approx(5.9 / 1.5) and "had 3.0 m" in f.message
