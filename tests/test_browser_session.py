"""School browser sessions use the same fictional accounts and disposable DB as the API tests."""

import os
from uuid import UUID, uuid4

import pytest

from tests.test_directory import setup

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School service")
ROOT = "/api/v1"
COOKIE = "__Host-oq-session"
HEADER = "X-Open-Quiz-Browser"


@pytest.fixture
def browser(s):
    learner, section = setup(s)
    path = f"/classes/{section}/learners/{learner}/card"
    card = s.call("teacher", path, "POST", {"mode": "pin"})
    headers = {
        HEADER: "start",
        "Origin": str(s.client.base_url).rstrip("/"),
        "Sec-Fetch-Site": "same-origin",
    }
    return headers, {"joinCode": card["joinCode"], "pin": card["pin"]}


def login(s, browser):
    headers, auth = browser
    res = s.client.post(ROOT + "/auth/join", headers=headers, json=auth)
    assert res.status_code == 200
    assert "token" not in res.json()
    cookie = res.headers["set-cookie"]
    for part in (COOKIE + "=", "HttpOnly", "Secure", "SameSite=Strict", "Path=/"):
        assert part in cookie
    assert "Domain=" not in cookie
    return {**headers, HEADER: res.json()["credentialId"], "Cookie": cookie.split(";")[0]}


def test_cookie_restore_expiration_and_logout(s, browser):
    h = login(s, browser)
    info = s.client.get(ROOT + "/auth/session", headers={**h, HEADER: "start"}).json()
    assert info["credentialId"] == h[HEADER] and "token" not in info
    assert info["personId"] == s.call("student", "/me")["personId"]
    assert s.sql(
        "SELECT expires_at-issued_at=interval '2 hours' FROM credential WHERE id=$1",
        UUID(h[HEADER]),
    )
    assert s.client.get(ROOT + "/me", headers=h).json()["expiresAt"] == info["expiresAt"]
    res = s.client.post(ROOT + "/auth/logout", headers=h, json={})
    assert res.status_code == 204 and "Max-Age=0" in res.headers["set-cookie"]
    assert s.client.get(ROOT + "/me", headers=h).status_code == 401
    h = login(s, browser)
    s.sql(
        "UPDATE credential SET issued_at=now()-interval '3 hours',expires_at=now()-interval '1 hour' WHERE id=$1",
        UUID(h[HEADER]),
    )
    assert s.client.get(ROOT + "/me", headers=h).status_code == 401


def test_cookie_requests_must_come_from_our_page(s, browser):
    headers, auth = browser
    for change in [
        {"Origin": "https://foreign.invalid"},
        {"Origin": "null"},
        {"Sec-Fetch-Site": "cross-site"},
    ]:
        denied = s.client.post(ROOT + "/auth/join", headers={**headers, **change}, json=auth)
        assert denied.status_code == 403 and "set-cookie" not in denied.headers
    h = login(s, browser)
    for unsafe in [
        {k: v for k, v in h.items() if k != HEADER},
        {k: v for k, v in h.items() if k != "Origin"},
        {**h, "Origin": "https://other.invalid"},
        {**h, "Sec-Fetch-Site": "same-site"},
    ]:
        assert s.client.post(ROOT + "/auth/logout", headers=unsafe, json={}).status_code in (
            401,
            403,
        )
    assert s.client.get(ROOT + "/me", headers={"Cookie": h["Cookie"]}).status_code == 401
    assert s.client.get(ROOT + "/me", headers={**h, HEADER: str(uuid4())}).status_code == 401
    assert (
        s.client.get(
            ROOT + "/me", headers={**h, "Cookie": h["Cookie"] + "; " + h["Cookie"]}
        ).status_code
        == 401
    )
    assert s.client.get(ROOT + "/me", headers=h).status_code == 200
    assert s.client.get(ROOT + "/admin/activity", headers=h).status_code == 403


def test_switching_people_retires_the_old_session(s, browser):
    old = login(s, browser)
    headers, auth = browser
    who, section = setup(s)
    peer = s.call("classmate", "/me")["personId"]
    card = s.call("teacher", f"/classes/{section}/learners/{peer}/card", "POST", {"mode": "icons"})
    new = login(
        s,
        (
            {**headers, "Cookie": old["Cookie"]},
            {"joinCode": card["joinCode"], "icons": card["icons"]},
        ),
    )
    assert s.client.get(ROOT + "/me", headers=old).status_code == 401
    assert s.client.get(ROOT + "/me", headers={**new, HEADER: old[HEADER]}).status_code == 401
    assert s.client.get(ROOT + "/me", headers=new).json()["personId"] == peer != who
    api = s.client.post(ROOT + "/auth/join", json=auth)
    assert api.json()["token"] and "set-cookie" not in api.headers


def test_connector_consent_cannot_replace_or_end_the_school_session(s, browser):
    from tests.test_directory import PASS

    me = s.call("teacher", "/me")["personId"]
    s.call("admin", "/admin/school", "PATCH", {"schoolCode": "maple"})
    invitation = s.call("admin", f"/admin/people/{me}/activation", "POST", {"username": "new"})
    h, _ = browser
    signup = s.client.post(
        ROOT + "/auth/activate",
        headers=h,
        json={"activationCode": invitation["activationCode"], "password": PASS},
    )
    assert signup.status_code == 200 and "token" not in signup.json()
    personal = {
        **h,
        HEADER: signup.json()["credentialId"],
        "Cookie": signup.headers["set-cookie"].split(";")[0],
    }
    approval = s.client.post(
        ROOT + "/auth/login",
        headers={**personal, HEADER: "approval:start"},
        json={"schoolCode": "maple", "username": "new", "password": PASS},
    )
    assert approval.status_code == 200 and "token" not in approval.json()
    assert approval.headers["set-cookie"].startswith("__Host-oq-approval=")
    grant = {
        **h,
        HEADER: "approval:" + approval.json()["credentialId"],
        "Cookie": approval.headers["set-cookie"].split(";")[0],
    }
    assert s.client.get(ROOT + "/classes", headers=grant).status_code == 403
    assert s.client.get(ROOT + "/me", headers=grant).status_code == 200
    assert s.client.post(ROOT + "/auth/logout", headers=grant, json={}).status_code == 204
    assert s.client.get(ROOT + "/me", headers=personal).status_code == 200


def test_lti_cookie_restores_only_the_launched_assignment(s, monkeypatch):
    from tests.test_lti import callback, initiate, message, prepare

    # The test server pins its origin to loopback. Its HTTPS cookie jar
    # forwards tool.example requests there using the fixture transport.
    origin = str(s.client.base_url).rstrip("/")
    root, task, other, _, _ = prepare(s, monkeypatch)
    code = callback(s, message(initiate(s)))
    headers = {HEADER: "start", "Origin": origin}
    res = s.client.post(ROOT + "/lti/redeem", headers=headers, json={"code": code})
    assert res.status_code == 200 and "token" not in res.json()
    assert len(res.headers.get_list("set-cookie")) == 2
    resumed = s.client.get(ROOT + "/auth/session", headers=headers)
    assert resumed.status_code == 200
    assert resumed.json()["assignmentId"] == task
    headers[HEADER] = resumed.json()["credentialId"]
    assert s.client.get(ROOT + root + "/practice/" + other, headers=headers).status_code == 404
    assert s.client.get(ROOT + root + "/practice/" + task, headers=headers).status_code == 200
