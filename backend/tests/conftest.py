"""Real application and database; the route engine and the ML service are stubbed at the HTTP level."""
import json
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from platform_api.clients import MlService, RouteEngine
from platform_api.config import Settings
from platform_api.db import Base
from platform_api.main import PREFIX, create_app

SHORT = [[72.8, 18.9], [60, 15], [51, 12.5], [43.4, 12.6], [41, 17], [34, 27]]       # through the Red Sea areas
LONG = [[72.8, 18.9], [70, 5], [60, 0], [50, -12]]


class Stub:
    """Scripted services. Change attributes to change the answers; `calls` records request bodies."""

    def __init__(self):
        self.calls = []
        self.wave, self.wind, self.risk = 1.5, 6.0, {"short": 30.0, "long": 20.0, "remaining": 20.0}
        self.weather = self.ml = self.configured = True
        self.quality = "ok"
        self.engine_answer = None       # an httpx.Response replacing the candidates answer
        self.old_engine = False

    def count(self, path):
        return sum(p == path for p, *_ in self.calls)

    def engine(self, r: httpx.Request) -> httpx.Response:
        body = json.loads(r.content) if r.content else {}
        self.calls.append((r.url.path, body, r.headers))
        if r.url.path.endswith("/candidates"):
            return self.engine_answer or httpx.Response(200, json={
                "status": "ok", "fewer_alternatives_reason": None, "warnings": [], "data_limitations": ["Engine limit."],
                "versions": {"engine": "t"}, "candidates": [
                    {"id": "short", "label": "Via Suez", "coordinates": SHORT, "warnings": [],
                     "traversed_passages": [{"id": "suez", "name": "Suez Canal", "x": 1}]},
                    {"id": "long", "label": "Open ocean", "coordinates": LONG, "warnings": [], "traversed_passages": []}]})
        if r.url.path.endswith("/route-conditions"):
            if not self.weather:
                return httpx.Response(502, json={})
            if self.old_engine and "visibility" in body["variables"]:
                return httpx.Response(422, json={"error": {"code": "VALIDATION_ERROR",
                                                           "message": "Unsupported variables: visibility"}})
            samples = [{"index": i, "distance_from_start_km": i * 100.0} for i in range(120)]
            t = datetime.now(timezone.utc).isoformat()
            values = [{"sample_index": i, "variable": k, "value": v, "quality": self.quality, "retrieved_at": t}
                      for i in range(120) for k, v in (("wave_height", self.wave), ("wind_speed_10m", self.wind))]
            return httpx.Response(200, json={"provider": {"name": "Stub weather", "configured": self.configured,
                                                          "attribution": "Stub"}, "samples": samples,
                                             "values": values if self.configured else []})
        if r.url.path.endswith("/providers"):
            return httpx.Response(200, json={"providers": [{"name": "Stub weather", "configured": self.configured}]})
        return httpx.Response(200, json={})

    def model(self, r: httpx.Request) -> httpx.Response:
        if r.url.path.endswith("/health"):
            return httpx.Response(200 if self.ml else 503)
        body = json.loads(r.content)
        self.calls.append((r.url.path, body, r.headers))
        if not self.ml:
            return httpx.Response(500)
        m = {"version": "1", "training_data": "SYNTHETIC", "trained_at": "2027-01-01T00:00:00Z", "validated": False,
             "notice": "Synthetic."}
        routes = []
        for x in body["routes"]:
            score = self.risk[x["candidate_id"]]
            cls = "SEVERE" if score >= 75 else "MODERATE" if score >= 25 else "LOW"
            nm = sum(s["distance_nm"] for s in x["segments"])
            routes.append({"candidate_id": x["candidate_id"], "warnings": [], "risk": {
                "score": score, "low": score - 5, "high": score + 5, "classification": cls, "explanation": ["Because."],
                "segments": [{"index": s["index"], "score": score, "classification": cls, "contributions": [
                    {"feature": "wave_height_m", "label": "Waves", "contribution": 3.0, "extra": 1}]}
                    for s in x["segments"]]},
                "fuel": {"value_t": nm / 10, "low_t": nm / 11, "high_t": nm / 9, "method": "ml", "segments": [
                    {"index": s["index"], "value_t": s["distance_nm"] / 10} for s in x["segments"]]}})
        return httpx.Response(200, json={"models": {"risk": {"name": "risk", **m}, "fuel": {"name": "fuel", **m}},
                                         "routes": routes})


@pytest.fixture
def stub():
    return Stub()


@pytest.fixture
def make_app(tmp_path, stub):
    made = []

    def make(**settings):
        url = os.environ.get("TEST_DATABASE_URL") or f"sqlite:///{tmp_path}/test.db"
        cfg = Settings(**{"env": "test", "database_url": url, "jwt_secret": "s" * 32, "allowed_origins": (),
                          "cookie_secure": True, "admin_email": "", "admin_password": "", "auth_per_ip": 1000,
                          "plans_per_minute": 100, **settings})
        app = create_app(cfg, RouteEngine("http://engine", httpx.MockTransport(stub.engine)),
                         MlService("http://ml", httpx.MockTransport(stub.model)), background=False)
        if not made:
            Base.metadata.drop_all(app.state.db.engine)
            Base.metadata.create_all(app.state.db.engine)
        made.append(app)
        return app
    yield make
    for app in made:
        app.state.db.engine.dispose()


@pytest.fixture
def app(make_app):
    return make_app()


@pytest.fixture
def client(app):
    with TestClient(app, base_url="https://testserver" + PREFIX + "/") as c:
        yield c


PASSWORD = "correct horse battery"


class Api:
    """A signed-in user."""

    def __init__(self, app, email):
        self.http = TestClient(app, base_url="https://testserver")
        r = self.http.post(PREFIX + "/auth/register", json={"email": email, "password": PASSWORD, "displayName": "T"})
        assert r.status_code == 201, r.text
        self.user = r.json()["user"]
        self.headers = {"Authorization": "Bearer " + r.json()["accessToken"]}

    def __call__(self, method, path, body=None, expect=200):
        r = self.http.request(method, PREFIX + path, json=body, headers=self.headers)
        assert r.status_code == expect, f"{method} {path}: {r.status_code} {r.text[:500]}"
        return r.json() if r.content else None


VESSEL = {"name": "Test", "vesselType": "bulk_carrier", "serviceSpeedKn": 14, "refSpeedKn": 14,
          "refConsumptionTpd": 33, "fuelType": "VLSFO", "maxWaveHeightM": 6, "dailyOperatingCostUsd": 7000}


def voyage_body(vessel_id, **extra):
    return {"name": "Trip", "vesselId": vessel_id, "origin": {"name": "Mumbai", "lon": 72.8, "lat": 18.9},
            "destination": {"name": "Suez", "lon": 34, "lat": 27}, "fuelPriceUsdPerT": 600,
            "departureTime": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat(), **extra}


@pytest.fixture
def api(app):
    return Api(app, "a@example.com")


@pytest.fixture
def trip(app, api):
    """Helpers that bring a voyage to a given state."""
    vessel = api("POST", "/vessels", VESSEL, 201)

    def create(**extra):
        return api("POST", "/voyages", voyage_body(vessel["id"], **extra), 201)["id"]

    def select(vid, plan, candidate=None, **extra):
        return api("POST", f"/voyages/{vid}/select", {"planId": plan["id"], "acknowledgeLimitations": True,
                   "candidateId": candidate or plan["recommendation"]["candidateId"], **extra})

    def active(candidate=None, **extra):
        vid = create(**extra)
        plan = api("POST", f"/voyages/{vid}/plan")
        select(vid, plan, candidate, overrideReason="test")
        api("POST", f"/voyages/{vid}/start")
        return vid, plan
    return SimpleNamespace(vessel=vessel, create=create, select=select, active=active)
