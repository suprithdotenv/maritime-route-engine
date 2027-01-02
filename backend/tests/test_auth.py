import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.exc import OperationalError, StatementError

from conftest import PASSWORD, VESSEL, Api, voyage_body
from platform_api.db import User
from platform_api.main import PREFIX, create_app
from platform_api.config import Settings

A = PREFIX + "/auth"


def login(http, password=PASSWORD, **kw):
    return http.post(A + "/login", json={"email": "A@example.com", "password": password}, **kw)


def test_register_login_and_cookie_flags(app, api):
    r = login(api.http)
    assert r.status_code == 200 and r.json()["user"]["role"] == "OPERATOR" and "refresh" not in r.text.lower()
    cookie = r.headers["set-cookie"]
    for flag in ("HttpOnly", "Secure", "SameSite=strict", "Path=/api/platform/v1/auth"):
        assert flag.lower() in cookie.lower()
    r = api.http.post(A + "/register", json={"email": "a@EXAMPLE.com", "password": PASSWORD, "displayName": "x"})
    assert (r.status_code, r.json()["error"]["code"]) == (409, "CONFLICT")


def test_sign_in_errors_do_not_reveal_accounts(api):
    wrong = login(api.http, "nope").json()["error"]
    other = api.http.post(A + "/login", json={"email": "zz@example.com", "password": "nope"}).json()["error"]
    assert wrong["message"] == other["message"]


def test_account_is_throttled_even_with_the_right_password(api):
    for _ in range(8):
        assert login(api.http, "nope").status_code == 401
    r = login(api.http)
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 0


def test_a_stranger_cannot_lock_the_owner_out(app, api):
    stranger = TestClient(app, base_url="https://testserver", client=("203.0.113.9", 1))
    assert [login(stranger, "nope").status_code for _ in range(9)][-1] == 429
    assert login(api.http).status_code == 200


def test_guessing_from_many_addresses_hits_a_ceiling(make_app):
    app = make_app(login_account_ceiling=3)
    codes = [login(TestClient(app, client=(f"203.0.113.{i}", 1)), "nope").status_code for i in range(4)]
    assert codes == [401, 401, 401, 429]


def test_address_is_throttled(make_app):
    http = TestClient(make_app(auth_per_ip=3))
    codes = [http.post(A + "/login", json={"email": f"{i}@example.com", "password": "x"}).status_code for i in range(4)]
    assert codes == [401, 401, 401, 429]


def test_refresh_rotates_and_reuse_ends_the_session(api):
    old = api.http.cookies["viq_refresh"]
    assert api.http.post(A + "/refresh").status_code == 200
    new = api.http.cookies["viq_refresh"]
    assert new != old
    thief = TestClient(api.http.app, base_url="https://testserver", cookies={"viq_refresh": old})
    assert thief.post(A + "/refresh").status_code == 401
    assert api.http.post(A + "/refresh").status_code == 401      # the whole family is revoked


def test_logout_and_password_change_revoke(api):
    token = api.http.cookies["viq_refresh"]
    assert api.http.post(A + "/logout").status_code == 204
    assert TestClient(api.http.app, cookies={"viq_refresh": token}).post(A + "/refresh").status_code == 401
    login(api.http)
    assert api("POST", "/me/password", {"currentPassword": "bad", "newPassword": "n" * 12}, 400)
    api("POST", "/me/password", {"currentPassword": PASSWORD, "newPassword": "n" * 12}, 204)
    assert api.http.post(A + "/refresh").status_code == 401
    assert login(api.http).status_code == 401 and login(api.http, "n" * 12).status_code == 200


def test_foreign_origin_is_refused(api, make_app):
    assert login(api.http, headers={"Origin": "https://evil.example"}).status_code == 403
    assert login(api.http, headers={"Origin": "null"}).status_code == 403
    assert login(api.http, headers={"Origin": "https://testserver"}).status_code == 200


@pytest.mark.parametrize("claims,key,alg", [
    ({}, "x" * 32, "HS256"), ({"aud": "other"}, "s" * 32, "HS256"), ({"exp": 1}, "s" * 32, "HS256"),
    ({}, "", "none")])
def test_forged_tokens_are_rejected(api, claims, key, alg):
    body = {"iss": "voyageiq-platform", "aud": "voyageiq-platform", "sub": api.user["id"], "exp": 4e9, **claims}
    api.headers = {"Authorization": "Bearer " + jwt.encode(body, key, alg)}
    api("GET", "/me", expect=401)


def test_every_endpoint_needs_a_session(app):
    http, seen = TestClient(app), 0
    for path, methods in app.openapi()["paths"].items():
        if path.startswith(A) or path == PREFIX + "/health":
            continue
        for m in methods:
            r = http.request(m, path.replace("{", "").replace("}", ""), json={})
            assert r.status_code == 401, (m, path)
            seen += 1
    assert seen >= 25


def test_profile(api):
    p = {"safety": 1, "fuel": 2, "time": 3, "cost": 4}
    assert api("PATCH", "/me", {"displayName": "New", "priorities": p})["priorities"] == p
    assert api("GET", "/me")["displayName"] == "New"
    api("PATCH", "/me", {"role": "ADMIN"}, 400)
    api("PATCH", "/me", {"priorities": dict.fromkeys(p, 0)}, 400)


def test_admin_bootstrap_never_promotes(app, api, make_app):
    with TestClient(make_app(admin_email="a@example.com", admin_password="p" * 12)):
        assert api("GET", "/me")["role"] == "OPERATOR"
    with TestClient(make_app(admin_email="root@example.com", admin_password="p" * 12)) as c:
        r = c.post(A + "/login", json={"email": "root@example.com", "password": "p" * 12})
        assert r.json()["user"]["role"] == "ADMIN"


def test_unsafe_configuration_stops_the_start():
    with pytest.raises(SystemExit, match="JWT"):
        create_app(Settings(env="test", jwt_secret="short"))
    with pytest.raises(SystemExit, match="PostgreSQL"):
        create_app(Settings(env="production", jwt_secret="s" * 32, database_url="sqlite://"))


def test_errors_limits_and_headers(app, api):
    r = api.http.post(A + "/login", content=b"x" * 300_000)
    assert r.status_code == 413
    r = api.http.get(PREFIX + "/nothing", headers={"X-Request-ID": "abc-1"})
    assert r.status_code == 404 and r.json()["error"]["requestId"] == "abc-1" == r.headers["x-request-id"]
    assert r.headers["cache-control"] == "no-store"
    assert api.http.get("/live").status_code == api.http.get("/ready").status_code == 200
    states = {s["name"]: s["state"] for s in api("GET", "/system/status")["services"]}
    assert states == {"database": "UP", "route-engine": "UP", "ml-service": "UP", "weather": "UP",
                      "security-feed": "DISABLED"}


def test_users_are_isolated(app, api, trip):
    vid, plan = trip.active()
    other = Api(app, "b@example.com")
    for m, p, b in (("GET", "", None), ("DELETE", "", None), ("PATCH", "", {"name": "x"}), ("POST", "/plan", None),
                    ("GET", f"/plans/{plan['id']}", None), ("GET", "/monitoring", None), ("POST", "/monitor", None),
                    ("POST", "/complete", {}), ("POST", "/cancel", None), ("POST", "/start", None),
                    ("POST", "/rescore", {"priorities": {"safety": 1, "fuel": 1, "time": 1, "cost": 1}})):
        other(m, f"/voyages/{vid}{p}", b, 404)
    other("GET", "/vessels/" + trip.vessel["id"], expect=404)
    assert other("GET", "/voyages")["total"] == 0 and other("GET", "/dashboard")["counts"]["voyages"] == 0


def test_hostile_text_is_refused_and_secrets_stay_out_of_the_log(app, api, caplog):
    for body in ({"displayName": "a\x00b"}, {"displayName": "\ud800"}, {"\ud800": "\x00"}):
        r = api.http.patch(PREFIX + "/me", content=json.dumps(body), headers=api.headers)
        assert r.status_code == 400, r.text
    for path in ("/vessels/%00", "/voyages?status=%00"):
        assert api.http.get(PREFIX + path, headers=api.headers).status_code in (400, 404)
    with pytest.raises(StatementError) as x, app.state.db.tx() as s:
        s.add(User(email="a@example.com", password_hash="$argon2id$secret", display_name="x", priorities={}))
    assert "secret" not in str(x.value)


def test_database_outage_is_503(app, api):
    def down(*_):
        raise OperationalError("x", {}, Exception())
    event.listen(app.state.db.engine, "before_cursor_execute", down)
    r = api.http.get(PREFIX + "/me", headers=api.headers)
    event.remove(app.state.db.engine, "before_cursor_execute", down)
    assert r.status_code == 503 and r.headers["retry-after"]


def test_public_health(app, stub):
    r = TestClient(app).get(PREFIX + "/health")
    assert r.json() == {"status": "ok", "database": "UP", "mlService": "UP"}


postgres_only = pytest.mark.skipif("TEST_DATABASE_URL" not in os.environ, reason="needs row locks")


@postgres_only
def test_no_session_survives_a_password_change(app, api):
    for i in range(5):
        stop, latest = threading.Event(), [api.http.cookies["viq_refresh"]]

        def rotate():
            while not stop.is_set():
                http = TestClient(app, base_url="https://testserver", cookies={"viq_refresh": latest[0]})
                if http.post(A + "/refresh").status_code != 200:
                    return
                latest[0] = http.cookies["viq_refresh"]
        t = threading.Thread(target=rotate)
        t.start()
        old, new = (PASSWORD, "n" * 12) if i % 2 == 0 else ("n" * 12, PASSWORD)
        api("POST", "/me/password", {"currentPassword": old, "newPassword": new}, 204)
        stop.set()
        t.join()
        assert TestClient(app, base_url="https://testserver", cookies={"viq_refresh": latest[0]}).post(
            A + "/refresh").status_code == 401
        assert login(api.http, new).status_code == 200


@postgres_only
def test_no_session_survives_sign_out(app, api):
    for _ in range(10):
        login(api.http)
        token = {"viq_refresh": api.http.cookies["viq_refresh"]}
        a, b = (TestClient(app, base_url="https://testserver", cookies=token) for _ in range(2))
        with ThreadPoolExecutor(2) as pool:
            list(pool.map(lambda x: x[0].post(A + x[1]), ((a, "/refresh"), (b, "/logout"))))
        assert a.post(A + "/refresh").status_code == 401


@postgres_only
def test_deleting_a_vessel_while_creating_a_voyage(api):
    for _ in range(15):
        v = api("POST", "/vessels", VESSEL, 201)["id"]
        with ThreadPoolExecutor(2) as pool:
            a = pool.submit(api.http.delete, f"{PREFIX}/vessels/{v}", headers=api.headers)
            b = pool.submit(api.http.post, f"{PREFIX}/voyages", json=voyage_body(v), headers=api.headers)
        assert (a.result().status_code, b.result().status_code) in ((204, 400), (409, 201))
