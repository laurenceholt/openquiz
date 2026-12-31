"""Synthetic LTI 1.3 launches with a local signing key and a fictional school."""

import json
import time
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from joserfc import jwt
from joserfc.jwk import RSAKey

from openquizme.lti import CLAIM, LEARNER

AUTH = "https://platform.example/oidc/auth"
ISSUER = "https://platform.example"
ORIGIN = "https://tool.example"
TARGET = ORIGIN + "/api/v1/lti/launch"
LOGIN = ORIGIN + "/api/v1/lti/login"
PLAYER = ORIGIN + "/school/"
PARAMS = {
    "iss": ISSUER,
    "login_hint": "student hint",
    "target_link_uri": TARGET,
    "lti_message_hint": "opaque",
    "lti_deployment_id": "district",
    "client_id": "tool",
}
KEY = RSAKey.generate_key(parameters={"kid": "test"})
OTHER = RSAKey.generate_key(parameters={"kid": "test"})


def prepare(s, monkeypatch):
    s.client.base_url = ORIGIN
    me = s.call("student", "/me")
    for k, v in {
        "SCHOOL_ID": me["schoolId"],
        "ISSUER": ISSUER,
        "CLIENT_ID": "tool",
        "DEPLOYMENT_ID": "district",
        "AUTH_URL": AUTH,
        "LAUNCH_URL": TARGET,
        "PLAYER_URL": PLAYER,
        "JWKS": json.dumps({"keys": [KEY.as_dict(private=False)]}),
    }.items():
        monkeypatch.setenv("OQ_LTI_" + k, v)
    s.connect()
    section = s.call("teacher", "/classes")["data"][0]["id"]
    root = "/classes/" + section
    person = "/admin/people/" + me["personId"] + "/lti"
    s.call("admin", person, "PUT", {"subject": "subject-1"}, 204)
    item = s.call("agent", "/items")["data"][0]["id"]
    body = {"title": "LMS demo", "itemIds": [item], "learnerIds": [me["personId"]]}
    task = s.call("teacher", root + "/assignments", "POST", body, 201, "assign")
    other = s.call("teacher", root + "/assignments", "POST", body, 201, "other")
    resource = root + "/assignments/" + task["id"] + "/lti"
    s.call("agent", resource, "PUT", {"resourceLinkId": "resource-1"}, 204)
    return root, task["id"], other["id"], resource, person


def initiate(s, method="GET"):
    if method == "GET":
        response = s.client.get(LOGIN, params=PARAMS, follow_redirects=False)
    else:
        response = s.client.post(LOGIN, data=PARAMS, follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"].startswith(AUTH + "?")
    assert (
        "HttpOnly" in response.headers["set-cookie"] and "Secure" in response.headers["set-cookie"]
    )
    q = {k: v[0] for k, v in parse_qs(urlsplit(response.headers["location"]).query).items()}
    assert q["response_mode"] == "form_post" and q["response_type"] == "id_token"
    assert q["redirect_uri"] == TARGET and q["lti_message_hint"] == "opaque"
    return q


def message(q, changes=None, key=KEY):
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "sub": "subject-1",
        "aud": "tool",
        "iat": now,
        "exp": now + 120,
        "nonce": q["nonce"],
        CLAIM + "message_type": "LtiResourceLinkRequest",
        CLAIM + "version": "1.3.0",
        CLAIM + "deployment_id": "district",
        CLAIM + "resource_link": {"id": "resource-1"},
        CLAIM + "target_link_uri": TARGET,
        CLAIM + "roles": [LEARNER],
    }
    claims.update(changes or {})
    return {
        "state": q["state"],
        "id_token": jwt.encode({"alg": "RS256", "kid": "test"}, claims, key),
    }


def callback(s, data, status=303):
    result = s.client.post(TARGET, data=data, follow_redirects=False)
    assert result.status_code == status, (result.status_code, result.text)
    if status == 303:
        assert result.headers["location"].startswith(PLAYER + "#lti=")
        assert "id_token" not in result.headers["location"]
        return urlsplit(result.headers["location"]).fragment[4:]


def test_linked_student_only_receives_assigned_resource(s, monkeypatch):
    root, task, other, resource, person = prepare(s, monkeypatch)
    data = message(initiate(s, "POST"), {"aud": ["tool", "other"], "azp": "tool"})
    code = callback(s, data)
    callback(s, data, 401)
    login = s.call(None, "/lti/redeem", "POST", {"code": code})
    s.call(None, "/lti/redeem", "POST", {"code": code}, 401)
    assert (
        login["role"] == "student"
        and login["assignmentId"] == task
        and login["classId"] == root.split("/")[-1]
    )
    s.tokens["lti"] = login["token"]
    assert s.call("lti", "/me")["personId"] == s.call("student", "/me")["personId"]
    assert [t["id"] for t in s.call("lti", root + "/practice")["data"]] == [task]
    play = root + "/practice/" + task
    q = s.call("lti", play)["items"][0]
    assert "rubric" not in q
    s.call("lti", root + "/practice/" + other, status=404)
    key = s.call("teacher", "/items/" + q["id"])["rubric"]
    answer = {"itemId": q["id"], "answer": key, "submissionId": str(uuid4())}
    s.call("lti", root + "/practice/" + other + "/responses", "POST", answer, 404)
    assert s.call("lti", play + "/responses", "POST", answer, 201)["correct"]
    s.call("agent", resource, "DELETE", status=204)
    s.call("lti", "/me", status=401)
    callback(s, message(initiate(s)), 401)
    s.call("admin", person, "DELETE", status=204)


def test_no_launch_with_bad_signatures_or_claims(s, monkeypatch):
    prepare(s, monkeypatch)
    for change in [
        {"iss": "https://wrong.example"},
        {"aud": "wrong"},
        {"aud": ["tool", "wrong"]},
        {"azp": "wrong"},
        {"sub": "unlinked"},
        {"nonce": "wrong"},
        {"iat": 0},
        {"exp": 1},
        {CLAIM + "roles": []},
        {CLAIM + "deployment_id": "other"},
        {CLAIM + "version": "1.0.0"},
        {CLAIM + "resource_link": {"id": "other"}},
        {CLAIM + "target_link_uri": "https://wrong.example"},
        {CLAIM + "message_type": "LtiDeepLinkingRequest"},
    ]:
        callback(s, message(initiate(s), change), 401)
    q = initiate(s)
    callback(s, message(q, key=OTHER), 401)
    callback(s, message(q), 401)
    assert s.sql("SELECT count(*) FROM lti_handoff") == 0


def test_launch_requires_links_registration_and_browser(s, monkeypatch):
    root, _task, other, resource, person = prepare(s, monkeypatch)
    s.call("teacher", person, "PUT", {"subject": "changed"}, 403)
    s.call("other_admin", person, "PUT", {"subject": "changed"}, 404)
    s.call("teacher2", resource, "PUT", {"resourceLinkId": "another"}, 404)
    s.call("teacher", resource, "PUT", {"resourceLinkId": "another"}, 409)
    s.call(
        "teacher",
        root + "/assignments/" + other + "/lti",
        "PUT",
        {"resourceLinkId": "resource-1"},
        409,
    )
    s.call("admin", person, "PUT", {"subject": "other"}, 409)
    s.call(
        "admin",
        "/admin/people/" + s.call("classmate", "/me")["personId"] + "/lti",
        "PUT",
        {"subject": "subject-2"},
        204,
    )
    callback(s, message(initiate(s), {"sub": "subject-2"}), 401)
    data = message(initiate(s))
    s.client.cookies.clear()
    callback(s, data, 401)
    code = callback(s, message(initiate(s)))
    s.client.cookies.clear()
    s.call(None, "/lti/redeem", "POST", {"code": code}, 401)
    code = callback(s, message(initiate(s)))
    s.call("admin", person, "DELETE", status=204)
    s.call(None, "/lti/redeem", "POST", {"code": code}, 401)
    callback(s, message(initiate(s)), 401)


def test_lti_disabled_and_misconfiguration(s, monkeypatch):
    monkeypatch.delenv("OQ_LTI_ISSUER", raising=False)
    s.call(None, "/lti/login", status=503, **PARAMS)
    prepare(s, monkeypatch)
    for field in ("iss", "target_link_uri", "client_id", "lti_deployment_id"):
        s.call(None, "/lti/login", status=401, **{**PARAMS, field: "bad"})
    monkeypatch.setenv("OQ_LTI_PLAYER_URL", "https://wrong-origin.example/school")
    s.call(None, "/lti/login", status=503, **PARAMS)


def test_stale_launch_and_identity_removal(s, monkeypatch):
    *_, person = prepare(s, monkeypatch)
    request = message(initiate(s))
    s.sql("UPDATE lti_challenge SET expires_at=now()-interval '1 second'")
    callback(s, request, 401)
    code = callback(s, message(initiate(s)))
    s.sql("UPDATE lti_handoff SET expires_at=now()-interval '1 second'")
    s.call(None, "/lti/redeem", "POST", {"code": code}, 401)
    code = callback(s, message(initiate(s)))
    login = s.call(None, "/lti/redeem", "POST", {"code": code})
    s.tokens["lti"] = login["token"]
    s.call("admin", person, "DELETE", status=204)
    s.call("lti", "/me", status=401)
    assert s.call("student", "/me")["personId"] == login["personId"]
