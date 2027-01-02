import threading
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from conftest import VESSEL, voyage_body
from sqlalchemy import select

from platform_api.db import Plan, Position, Voyage


def test_vessel_crud_and_validation(api, trip):
    vid = trip.vessel["id"]
    assert api("PUT", f"/vessels/{vid}", {**VESSEL, "imoNumber": "9074729"})["imoNumber"] == "9074729"
    for bad in ({"imoNumber": "9074720"}, {"serviceSpeedKn": 0}, {"vesselType": "ufo"}, {"name": " "}, {"extra": 1},
                {"dwtT": "NaN"}):
        e = api("POST", "/vessels", {**VESSEL, **bad}, 400)["error"]
        assert e["code"] == "VALIDATION_ERROR" and next(iter(bad)) in e["details"]["fields"]
    trip.create()
    api("DELETE", f"/vessels/{vid}", expect=409)
    spare = api("POST", "/vessels", VESSEL, 201)["id"]
    api("DELETE", f"/vessels/{spare}", expect=204)


def test_voyage_validation(api, trip):
    v = trip.vessel["id"]
    for bad in ({"departureTime": "2020-01-01T00:00:00Z"}, {"departureTime": "2027-01-05T00:00:00"}, {"vesselId": "x"},
                {"destination": {"name": "x", "lon": 72.8, "lat": 18.9}}, {"origin": {"name": "x", "lon": 181, "lat": 0}},
                {"departureTime": "0001-01-01T00:00:00+05:00"}, {"departureTime": "9999-12-31T23:59:59-05:00"},
                {"vesselId": "\x00"}, {"priorities": {"safety": 0, "fuel": 0, "time": 0, "cost": 0}}):
        api("POST", "/voyages", voyage_body(v, **bad), 400)
    api("GET", "/voyages?size=101", expect=400)


def test_plan_document(api, trip, stub):
    vid = trip.create()
    plan = api("POST", f"/voyages/{vid}/plan")
    assert not plan["degraded"] and plan["recommendation"]["candidateId"]
    assert plan["models"]["risk"]["validated"] is False and plan["models"]["fuel"]["trainingData"] == "SYNTHETIC"
    assert [s["kind"] for s in plan["sources"]] == ["ROUTING", "WEATHER_OCEAN", "SECURITY", "RISK_MODEL", "FUEL_MODEL"]
    assert "Engine limit." in plan["limitations"]
    short = next(c for c in plan["candidates"] if c["id"] == "short")
    assert short["security"]["maxLevel"] == 3 and short["passages"] == [{"id": "suez", "name": "Suez Canal"}]
    assert sum(s["distanceNm"] for s in short["segments"]) == pytest.approx(short["distanceNm"], abs=1)
    assert sum(s["fuelT"] for s in short["segments"]) == pytest.approx(short["fuel"]["valueT"], abs=1)
    assert short["cost"]["totalUsd"] == short["cost"]["fuelUsd"] + short["cost"]["operatingUsd"]
    assert short["segments"][-1]["eta"] == short["eta"]
    assert set(short["segments"][0]["riskFactors"][0]) == {"feature", "label", "contribution"}
    sent = next(b for p, b, _ in stub.calls if p == "/v1/predict")
    assert max(s["security_level"] for s in sent["routes"][0]["segments"]) == 3
    assert any(s["in_restricted_passage"] for s in sent["routes"][0]["segments"])
    headers = stub.calls[0][2]
    assert headers["x-forwarded-for"] == "testclient" and headers["x-request-id"]
    voyage = api("GET", f"/voyages/{vid}")
    assert voyage["status"] == "PLANNED" and voyage["latestPlan"] == plan == api("GET", f"/voyages/{vid}/plans/{plan['id']}")


def test_plan_without_weather(api, trip, stub):
    stub.weather = False
    plan = api("POST", f"/voyages/{trip.create()}/plan")
    assert plan["degraded"] and plan["recommendation"]["confidence"] == "LOW"
    for c in plan["candidates"]:
        assert c["weather"]["coverage"] == 0 and c["weather"]["maxWaveHeightM"] is None
        assert all(s["conditions"]["status"] == "UNAVAILABLE" and s["conditions"]["waveHeightM"] is None
                   for s in c["segments"])
    assert next(s for s in plan["sources"] if s["kind"] == "WEATHER_OCEAN")["status"] == "UNAVAILABLE"


def test_plan_without_models_uses_the_labelled_baseline(api, trip, stub):
    stub.ml = False
    plan = api("POST", f"/voyages/{trip.create()}/plan")
    assert plan["degraded"] and plan["models"] is None and plan["recommendation"]["confidence"] == "LOW"
    for c in plan["candidates"]:
        assert c["risk"] is None and c["fuel"]["method"] == "cube_law_baseline"
        assert c["fuel"]["valueT"] == pytest.approx(33 * c["durationHours"] / 24, rel=.01)
        assert "safety" not in [x["key"] for x in c["score"]["components"]]


def test_plan_with_an_older_engine_and_an_unconfigured_provider(api, trip, stub):
    stub.old_engine = True
    assert not api("POST", f"/voyages/{trip.create()}/plan")["degraded"]
    stub.configured = False
    plan = api("POST", f"/voyages/{trip.create()}/plan")
    assert any("No weather provider" in w for w in plan["warnings"])


def test_unroutable_and_waves_over_the_limit(api, trip, stub):
    stub.wave = 7
    plan = api("POST", f"/voyages/{trip.create()}/plan")
    assert plan["recommendation"]["candidateId"] is None and not any(c["feasible"] for c in plan["candidates"])
    stub.engine_answer = httpx.Response(200, json={"status": "no_route", "candidates": [], "message": "None."})
    vid = trip.create()
    assert api("POST", f"/voyages/{vid}/plan", expect=422)["error"]["code"] == "NO_FEASIBLE_ROUTE"
    assert api("GET", f"/voyages/{vid}")["status"] == "DRAFT"


def test_rescore_makes_a_new_plan_without_calling_services(api, trip, stub):
    vid = trip.create()
    plan, calls = api("POST", f"/voyages/{vid}/plan"), len(stub.calls)
    time_only = {"safety": 0, "fuel": 0, "time": 100, "cost": 0}
    new = api("POST", f"/voyages/{vid}/rescore", {"priorities": time_only})
    assert len(stub.calls) == calls and new["id"] != plan["id"] and new["priorities"] == time_only
    assert new["candidates"][0]["durationHours"] == min(c["durationHours"] for c in new["candidates"])
    assert api("GET", f"/voyages/{vid}/plans/{plan['id']}") == plan
    assert api("GET", f"/voyages/{vid}")["latestPlan"]["id"] == new["id"]


def test_selection_rules(api, trip):
    vid = trip.create()
    plan = api("POST", f"/voyages/{vid}/plan")
    best = plan["recommendation"]["candidateId"]
    other = next(c["id"] for c in plan["candidates"] if c["id"] != best)
    body = {"planId": plan["id"], "candidateId": other}
    api("POST", f"/voyages/{vid}/select", body, 400)
    body["acknowledgeLimitations"] = True
    assert "overrideReason" in api("POST", f"/voyages/{vid}/select", body, 400)["error"]["details"]["fields"]
    api("POST", f"/voyages/{vid}/select", {**body, "candidateId": "nope"}, 404)
    v = trip.select(vid, plan, other, overrideReason="Charter terms")
    assert v["status"] == "ROUTE_SELECTED" and v["selection"]["overrideReason"] == "Charter terms" and v["distanceNm"]
    assert trip.select(vid, plan)["selection"]["overrideReason"] is None


def test_changed_inputs_invalidate_the_plan(api, trip):
    vid = trip.create()
    plan = api("POST", f"/voyages/{vid}/plan")
    trip.select(vid, plan)
    assert api("PATCH", f"/voyages/{vid}", {"name": "Renamed"})["status"] == "ROUTE_SELECTED"
    v = api("PATCH", f"/voyages/{vid}", {"speedKn": 12})
    assert v["status"] == "DRAFT" and v["latestPlan"] is None and v["selection"] is None
    assert api("PATCH", f"/voyages/{vid}", {"speedKn": None})["speedKn"] is None
    api("PATCH", f"/voyages/{vid}", {"status": "ACTIVE"}, 400)
    api("POST", f"/voyages/{vid}/plan")
    api("POST", f"/voyages/{vid}/select", {"planId": plan["id"], "candidateId": "long", "acknowledgeLimitations": True,
                                           "overrideReason": "x"}, 409)


def test_changed_vessel_blocks_the_start(api, trip):
    vid = trip.create()
    trip.select(vid, api("POST", f"/voyages/{vid}/plan"))
    api("PUT", "/vessels/" + trip.vessel["id"], {**VESSEL, "maxWaveHeightM": 1})
    api("POST", f"/voyages/{vid}/start", expect=409)


def test_life_cycle(api, trip):
    vid = trip.create()
    for action in ("start", "complete", "monitor"):
        api("POST", f"/voyages/{vid}/{action}", expect=409)
    vid, _ = trip.active()
    for method, path in (("POST", "/plan"), ("POST", "/start"), ("DELETE", "")):
        api(method, f"/voyages/{vid}{path}", expect=409)
    api("PATCH", f"/voyages/{vid}", {"name": "x"}, 409)
    future = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    api("POST", f"/voyages/{vid}/complete", {"actualArrival": future}, 400)
    assert api("POST", f"/voyages/{vid}/complete", {"actualFuelT": 400})["status"] == "COMPLETED"
    api("POST", f"/voyages/{vid}/cancel", expect=409)
    assert api("GET", "/voyages?status=COMPLETED")["total"] == 1
    api("DELETE", f"/voyages/{vid}", expect=204)
    api("GET", f"/voyages/{vid}", expect=404)


def test_edit_during_planning_discards_the_plan_and_one_calculation_per_user(api, trip, stub):
    vid, entered, release = trip.create(), threading.Event(), threading.Event()
    original, result = stub.engine, {}

    def slow(r):
        entered.set()
        release.wait(10)
        return original(r)
    api.http.app.state.evaluator.engine.http = httpx.Client(base_url="http://e", transport=httpx.MockTransport(slow))
    t = threading.Thread(target=lambda: result.update(api("POST", f"/voyages/{vid}/plan", expect=409)))
    t.start()
    assert entered.wait(10)
    assert api("POST", f"/voyages/{vid}/plan", expect=429)["error"]["code"] == "RATE_LIMITED"
    api("PATCH", f"/voyages/{vid}", {"speedKn": 11})
    release.set()
    t.join(30)
    assert result["error"]["code"] == "INVALID_STATE" and api("GET", f"/voyages/{vid}")["latestPlan"] is None


# ------------------------------------------------------------------ monitoring
def report(api, vid, lon, lat, expect=201, ago_h=0.0, speed=14):
    at = (datetime.now(timezone.utc) - timedelta(hours=ago_h)).isoformat()
    return api("POST", f"/voyages/{vid}/positions", {"lon": lon, "lat": lat, "reportedAt": at, "speedKn": speed}, expect)


def unresolved(api, vid):
    return [(a["type"], a["severity"]) for a in api("GET", f"/voyages/{vid}/monitoring")["alerts"] if not a["resolvedAt"]]


def test_monitoring_raises_escalates_and_resolves(api, trip, stub):
    vid, _ = trip.active("long")
    report(api, vid, 70, 5)
    snap = api("POST", f"/voyages/{vid}/monitor")
    assert snap["position"]["source"] == "REPORTED" and snap["remainingNm"] > 0 and unresolved(api, vid) == []
    stub.wave = 4
    api("POST", f"/voyages/{vid}/monitor")
    api("POST", f"/voyages/{vid}/monitor")
    assert unresolved(api, vid) == [("WEATHER", "WARNING")]
    stub.wave = 7
    assert any("Highest waves" in c for c in api("POST", f"/voyages/{vid}/monitor")["changes"])
    assert unresolved(api, vid) == [("WEATHER", "CRITICAL")]
    stub.weather = False
    api("POST", f"/voyages/{vid}/monitor")      # losing the forecast does not close the weather alert
    assert sorted(unresolved(api, vid)) == [("DATA", "WARNING"), ("WEATHER", "CRITICAL")]
    stub.weather, stub.wave = True, 1.5
    api("POST", f"/voyages/{vid}/monitor")
    assert unresolved(api, vid) == []
    m = api("GET", f"/voyages/{vid}/monitoring")
    assert len(m["snapshots"]) == 6 and m["snapshots"][0]["at"] > m["snapshots"][-1]["at"]


def test_losing_only_the_wave_forecast_keeps_the_limit_alert(api, trip, stub):
    vid, _ = trip.active("long")
    stub.wave = 7
    api("POST", f"/voyages/{vid}/monitor")
    stub.wave = None
    api("POST", f"/voyages/{vid}/monitor")
    assert sorted(unresolved(api, vid)) == [("DATA", "WARNING"), ("WEATHER", "CRITICAL")]


def test_worse_by_a_step_raises_a_new_alert(api, trip, stub):
    vid, _ = trip.active("long")
    stub.wave = 7
    api("POST", f"/voyages/{vid}/monitor")
    first = api("GET", "/alerts?unacknowledged=true")["items"][0]
    api("POST", f"/alerts/{first['id']}/acknowledge")
    stub.wave = 7.5
    api("POST", f"/voyages/{vid}/monitor")
    assert api("GET", "/alerts?unacknowledged=true")["items"] == []
    stub.wave = 11
    api("POST", f"/voyages/{vid}/monitor")
    assert "11.0 m" in api("GET", "/alerts?unacknowledged=true")["items"][0]["message"]
    assert unresolved(api, vid) == [("WEATHER", "CRITICAL")]


def test_delay_alert_survives_the_report_going_stale(app, api, trip):
    vid, _ = trip.active("long")
    report(api, vid, 70, 5, speed=3)
    api("POST", f"/voyages/{vid}/monitor")
    assert ("ETA", "CRITICAL") in unresolved(api, vid)
    with app.state.db.tx() as s:
        s.scalar(select(Position)).reported_at = datetime.now(timezone.utc) - timedelta(hours=7)
    assert api("POST", f"/voyages/{vid}/monitor")["position"]["source"] == "ESTIMATED"
    assert ("ETA", "CRITICAL") in unresolved(api, vid)


def test_stopping_does_not_close_the_delay_alert(api, trip):
    vid, _ = trip.active("long")
    report(api, vid, 70, 5, speed=3)
    api("POST", f"/voyages/{vid}/monitor")
    report(api, vid, 70, 5, speed=0)
    api("POST", f"/voyages/{vid}/monitor")
    assert ("ETA", "CRITICAL") in unresolved(api, vid)


def test_times_run_from_the_report_and_not_before_departure(api, trip):
    def eta(vid):
        return datetime.fromisoformat(api("POST", f"/voyages/{vid}/monitor")["eta"])
    # Seen under way: the report's time counts, whether Start was pressed late or the vessel left early.
    for hours in (-20, 40):
        vid, _ = trip.active("long", departureTime=(datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat())
        report(api, vid, 70, 5)
        fresh = eta(vid)
        assert fresh - datetime.now(timezone.utc) < timedelta(days=6)
        vid, _ = trip.active("long", departureTime=(datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat())
        report(api, vid, 70, 5, ago_h=5.9)
        assert abs(fresh - eta(vid) - timedelta(hours=5.9)) < timedelta(minutes=5)
    vid, plan = trip.active("long", departureTime=(datetime.now(timezone.utc) + timedelta(hours=40)).isoformat())
    report(api, vid, 72.8, 18.9, speed=14)
    planned = datetime.fromisoformat(next(c for c in plan["candidates"] if c["id"] == "long")["eta"])
    assert abs(eta(vid) - planned) < timedelta(minutes=5) and unresolved(api, vid) == []


def test_position_age_counts_towards_arrival(app, api, trip):
    vid, plan = trip.active("long")
    with app.state.db.tx() as s:
        v = s.get(Voyage, vid)
        v.started_at -= timedelta(hours=10)
        v.input = {**v.input, "departureTime": (datetime.now(timezone.utc) - timedelta(hours=10)).isoformat()}
    report(api, vid, 70, 5)
    now_ = datetime.fromisoformat(api("POST", f"/voyages/{vid}/monitor")["eta"])
    with app.state.db.tx() as s:
        s.scalar(select(Position)).reported_at -= timedelta(hours=5)
    old = datetime.fromisoformat(api("POST", f"/voyages/{vid}/monitor")["eta"])
    assert timedelta(hours=4.9) < now_ - old < timedelta(hours=5.1)


def test_wind_alert_keeps_the_unresolved_wave_condition(api, trip, stub):
    api("PUT", "/vessels/" + trip.vessel["id"], {**VESSEL, "maxWaveHeightM": None})
    vid, _ = trip.active("long")
    for wave, wind in ((4.6, 6), (None, 30), (None, 8)):
        stub.wave, stub.wind = wave, wind
        api("POST", f"/voyages/{vid}/monitor")
    assert ("WEATHER", "WARNING") in unresolved(api, vid)
    stub.wave = 1.5
    api("POST", f"/voyages/{vid}/monitor")
    assert unresolved(api, vid) == []


def test_speed_is_derived_from_two_reports(api, trip):
    vid, _ = trip.active("long")
    report(api, vid, 70, 5, speed=3)
    api("POST", f"/voyages/{vid}/monitor")
    assert ("ETA", "CRITICAL") in unresolved(api, vid)
    vid, _ = trip.active("long")
    report(api, vid, 70, 5, ago_h=4, speed=3)
    report(api, vid, 69.2, 4.6, speed=None)       # about 54 nm in 4 h
    assert api("POST", f"/voyages/{vid}/monitor") and unresolved(api, vid) == []


def test_early_start(api, trip):
    vid = trip.create(departureTime=(datetime.now(timezone.utc) + timedelta(days=10)).isoformat())
    trip.select(vid, api("POST", f"/voyages/{vid}/plan"))
    api("POST", f"/voyages/{vid}/start", expect=409)
    vid, plan = trip.active("long", departureTime=(datetime.now(timezone.utc) + timedelta(hours=20)).isoformat())
    snap = api("POST", f"/voyages/{vid}/monitor")       # not departed: compared with the plan at its own departure
    assert snap["changes"] == [] and unresolved(api, vid) == []
    planned = next(c for c in plan["candidates"] if c["id"] == "long")["eta"]
    assert abs(datetime.fromisoformat(snap["eta"]) - datetime.fromisoformat(planned)) < timedelta(minutes=5)


def test_ending_a_voyage_resolves_its_alerts(api, trip):
    vid, _ = trip.active("long")
    report(api, vid, 71, 0)
    assert api("GET", "/dashboard")["counts"]["alerts"] == 1
    api("POST", f"/voyages/{vid}/cancel")
    assert api("GET", "/dashboard")["counts"]["alerts"] == 0


def test_old_plans_are_pruned_but_never_the_selected_one(app, api, trip, monkeypatch):
    monkeypatch.setattr("platform_api.planning.PLANS_KEPT", 3)
    vid = trip.create()
    plan = api("POST", f"/voyages/{vid}/plan")
    trip.select(vid, plan)
    for i in range(1, 7):
        last = api("POST", f"/voyages/{vid}/rescore", {"priorities": {"safety": i, "fuel": 1, "time": 1, "cost": 1}})
    with app.state.db.tx() as s:
        ids = set(s.scalars(select(Plan.id)))
    assert len(ids) == 4 and {plan["id"], last["id"]} <= ids
    api("POST", f"/voyages/{vid}/start")


def test_off_route_alert_acknowledge_and_dashboard(api, trip):
    vid, _ = trip.active("long")
    assert report(api, vid, 71, 0)["offRouteNm"] > 100
    report(api, vid, 70, 5, ago_h=5)        # an older report must not clear it
    open_ = api("GET", "/alerts?unacknowledged=true")["items"]
    assert [a["type"] for a in open_] == ["OFF_ROUTE"]
    d = api("GET", "/dashboard")
    assert d["counts"] == {"vessels": 1, "voyages": 1, "active": 1, "alerts": 1} and d["activeVoyages"][0]["openAlerts"] == 1
    assert api("POST", f"/alerts/{open_[0]['id']}/acknowledge")["acknowledgedAt"]
    assert api("GET", "/alerts?unacknowledged=true")["items"] == []
    report(api, vid, 70, 5)
    assert unresolved(api, vid) == []
    report(api, vid, 70, 5, 400, ago_h=72)
    report(api, vid, 70, 5, 400, ago_h=-1)


def test_old_report_is_dead_reckoned(app, api, trip):
    vid, _ = trip.active("long")
    with app.state.db.tx() as s:
        v = s.get(Voyage, vid)
        v.started_at -= timedelta(hours=20)
        v.input = {**v.input, "departureTime": "2026-12-01T00:00:00Z"}
        s.add(Position(voyage_id=vid, lon=70, lat=5, reported_at=datetime.now(timezone.utc) - timedelta(hours=10),
                       speed_kn=14, off_route_nm=0))
    snap = api("POST", f"/voyages/{vid}/monitor")
    assert snap["position"]["source"] == "ESTIMATED" and snap["position"]["lon"] < 70


def test_arrival_ends_monitoring_quietly(api, trip):
    vid, _ = trip.active("long")
    report(api, vid, 50, -12)
    snap = api("POST", f"/voyages/{vid}/monitor")
    assert snap["remainingNm"] == 0 and "Complete the voyage" in snap["changes"][0]


def test_scheduler_checks_due_active_voyages_once_and_survives_failures(app, api, trip, stub):
    first, second = trip.active()[0], trip.active()[0]
    trip.create()
    with app.state.db.tx() as s:
        s.get(Voyage, first).selected_candidate_id = "gone"
    assert app.state.monitor.run_due() == 1
    assert len(api("GET", f"/voyages/{second}/monitoring")["snapshots"]) == 1
    assert app.state.monitor.run_due() == 0
