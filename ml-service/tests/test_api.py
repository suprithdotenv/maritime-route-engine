import json
import shutil
import time

import pytest
from fastapi.testclient import TestClient

from voyageiq_ml.api import create_app
from voyageiq_ml.artifacts import DEFAULT_DIR, ArtifactError, load_bundle
from voyageiq_ml.schemas import PredictResponse

from .helpers import CALM, MONSOON, VESSEL, request, segment


def envelope(response, status, code):
    assert response.status_code == status, response.text
    body = response.json()
    assert set(body) == {"error"} and set(body["error"]) == {"code", "message", "details", "request_id"}
    assert body["error"]["code"] == code
    assert response.headers["x-request-id"] == body["error"]["request_id"]
    return body["error"]


def test_contract_shape(client):
    body = request([segment(i, **MONSOON) for i in range(4)], [segment(7, **CALM)])
    response = client.post("/v1/predict", json=body)
    assert response.status_code == 200
    out = PredictResponse.model_validate(response.json()).model_dump()
    assert out == response.json()
    assert [r["candidate_id"] for r in out["routes"]] == ["r0", "r1"]
    assert [s["index"] for s in out["routes"][1]["risk"]["segments"]] == [7]
    assert out["routes"][0]["risk"]["score"] > out["routes"][1]["risk"]["score"] + 30
    fuel = out["routes"][0]["fuel"]
    assert fuel["low_t"] < fuel["value_t"] < fuel["high_t"]
    assert sum(s["value_t"] for s in fuel["segments"]) == pytest.approx(fuel["value_t"], abs=0.02)
    for info in out["models"].values():
        assert info["training_data"] == "SYNTHETIC" and info["validated"] is False


def test_everything_null(client):
    keys = (*CALM, "security_level")
    vessel = {**dict.fromkeys(VESSEL), "vessel_type": "other", "service_speed_kn": 12}
    response = client.post("/v1/predict", json=request([segment(i, **dict.fromkeys(keys)) for i in range(3)], vessel=vessel))
    assert response.status_code == 200
    route = PredictResponse.model_validate(response.json()).routes[0]
    assert route.data_coverage == 0 and route.fuel.value_t is None
    assert route.risk.high - route.risk.low > 50 and route.risk.classification != "LOW"
    assert any("wave height" in w for w in route.warnings)


def test_coverage_counts_only_weather_and_ocean(client):
    out = client.post("/v1/predict", json=request([segment(security_level=2, in_restricted_passage=True)])).json()
    assert out["routes"][0]["data_coverage"] == 0
    half = [segment(0, **CALM), segment(1)]
    assert client.post("/v1/predict", json=request(half)).json()["routes"][0]["data_coverage"] == 0.5


def test_routes_do_not_influence_each_other(client):
    a, b = [segment(0, **MONSOON)], [segment(0, **CALM)]
    both = client.post("/v1/predict", json=request(a, b)).json()["routes"]
    alone = client.post("/v1/predict", json=request(a)).json()["routes"]
    assert both[0] == alone[0]


def test_out_of_range_values_warn(client):
    out = client.post("/v1/predict", json=request([segment(**{**CALM, "wave_height_m": 18})])).json()["routes"][0]
    assert any("outside the trained range" in w for w in out["warnings"])


@pytest.mark.parametrize("change", [
    {"wave_height_m": -1}, {"wave_height_m": "high"}, {"security_level": 5}, {"security_level": 2.5}, {"month": 13},
    {"lat": 91}, {"speed_kn": 0}, {"wave_heigth_m": 2}, {"heading_deg": None}, {"distance_nm": -1}])
def test_invalid_segments(client, change):
    error = envelope(client.post("/v1/predict", json=request([segment(**{**CALM, **change})])), 400, "VALIDATION_ERROR")
    assert next(iter(change)) in error["details"]["errors"][0]["field"]


def test_invalid_requests(client):
    ok = segment(**CALM)
    bad = [request(), request([]), request(*[[ok]] * 6), request([segment(i) for i in range(501)]), request([ok, ok]),
           request([ok], vessel={**VESSEL, "vessel_type": "submarine"}), request([ok], vessel={"vessel_type": "tanker"}), {}]
    duplicate = request([ok], [ok])
    duplicate["routes"][1]["candidate_id"] = "r0"
    for body in (*bad, duplicate):
        envelope(client.post("/v1/predict", json=body), 400, "VALIDATION_ERROR")
    envelope(client.post("/v1/predict", content="{not json"), 400, "VALIDATION_ERROR")
    nan = json.dumps(request([segment(wave_height_m=float("nan"))]))
    envelope(client.post("/v1/predict", content=nan, headers={"content-type": "application/json"}), 400, "VALIDATION_ERROR")


def test_body_limit_with_and_without_content_length():
    with TestClient(create_app(max_body_bytes=2000)) as small:
        big = json.dumps(request([segment(i, **CALM) for i in range(20)])).encode()
        envelope(small.post("/v1/predict", content=big), 413, "PAYLOAD_TOO_LARGE")
        chunks = (big[i:i + 500] for i in range(0, len(big), 500))
        envelope(small.post("/v1/predict", content=chunks), 413, "PAYLOAD_TOO_LARGE")
        assert small.post("/v1/predict", json=request([segment(**CALM)])).status_code == 200


def test_request_id(client):
    assert client.get("/v1/live", headers={"x-request-id": "abc-123"}).headers["x-request-id"] == "abc-123"
    assert client.get("/v1/live", headers={"x-request-id": "bad id\t{}"}).headers["x-request-id"] != "bad id\t{}"
    envelope(client.get("/nope"), 404, "NOT_FOUND")
    envelope(client.get("/v1/predict"), 405, "METHOD_NOT_ALLOWED")


def test_health_and_models(client):
    assert client.get("/v1/live").status_code == client.get("/v1/health").status_code == 200
    cards = client.get("/v1/models").json()
    for name in ("risk", "fuel"):
        assert cards[name]["training_data"] == "SYNTHETIC" and cards[name]["validated"] is False
        assert cards[name]["metrics"]["segment"]["model"]
    assert cards["limits"]


def test_docs_are_off_in_production(client):
    assert client.get("/docs").status_code == 200
    with TestClient(create_app(production=True)) as production:
        for path in ("/docs", "/redoc", "/openapi.json"):
            envelope(production.get(path), 404, "NOT_FOUND")


def test_altered_artifact_is_refused(tmp_path):
    for name in ("manifest.json", "model_card.json", "risk.skops", "fuel.skops"):
        shutil.copy(DEFAULT_DIR / name, tmp_path / name)
    data = bytearray((tmp_path / "risk.skops").read_bytes())
    data[1000] ^= 1
    (tmp_path / "risk.skops").write_bytes(data)
    with pytest.raises(ArtifactError, match="SHA-256"):
        load_bundle(tmp_path)
    with TestClient(create_app(artifact_dir=tmp_path)) as broken:
        assert broken.get("/v1/live").status_code == 200
        envelope(broken.get("/v1/health"), 503, "MODEL_NOT_READY")
        envelope(broken.get("/v1/models"), 503, "MODEL_NOT_READY")
        envelope(broken.post("/v1/predict", json=request([segment(**CALM)])), 503, "MODEL_NOT_READY")


def test_internal_errors_use_the_envelope(client, monkeypatch):
    def fail(*_):
        raise RuntimeError("secret detail")
    monkeypatch.setattr("voyageiq_ml.api.predict", fail)
    error = envelope(client.post("/v1/predict", json=request([segment(**CALM)])), 500, "INTERNAL_ERROR")
    assert "secret" not in json.dumps(error)


def test_full_size_request_is_fast(client):
    body = request(*[[segment(i, **{**MONSOON, "wave_height_m": (i % 90) / 10, "security_level": i % 5,
                                    "in_restricted_passage": i % 7 == 0}) for i in range(500)] for _ in range(5)])
    started = time.perf_counter()
    response = client.post("/v1/predict", json=body)
    assert response.status_code == 200
    assert time.perf_counter() - started < 4      # generous for shared CI machines; the target is 2 s
