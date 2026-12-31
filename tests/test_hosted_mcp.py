"""Hosted and stdio connectors must enforce the same live school grant."""

import base64
import hashlib
import os
import secrets
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School connector")


@pytest.mark.parametrize("role", ["teacher", "admin"])
def test_discovery_consent_and_revocation(s, role):
    origin = str(s.client.base_url).rstrip("/")
    resource = origin + "/mcp"
    denied = s.client.post("/mcp", json={})
    assert denied.status_code == 401
    assert (
        origin + "/.well-known/oauth-protected-resource/mcp" in denied.headers["www-authenticate"]
    )
    assert s.client.get("/.well-known/oauth-protected-resource/mcp").json()["resource"] == resource
    server = s.client.get("/.well-known/oauth-authorization-server").json()
    assert server["code_challenge_methods_supported"] == ["S256"]
    redirect = "http://127.0.0.1:48765/callback"
    register = {
        "client_name": "Local coach",
        "redirect_uris": [redirect],
        "token_endpoint_auth_method": "none",
    }
    assert (
        s.client.post(
            "/oauth/register", json={**register, "redirect_uris": ["https://other.invalid/"]}
        ).status_code
        == 400
    )
    registration = s.client.post("/oauth/register", json=register)
    assert registration.status_code == 201
    client = registration.json()["client_id"]
    verifier = secrets.token_urlsafe(32)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    )
    params = {
        "client_id": client,
        "resource": resource,
        "redirect_uri": redirect,
        "response_type": "code",
        "state": "fictional-state",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    for bad in (
        {"redirect_uri": "https://other.invalid"},
        {"resource": "https://other.invalid/mcp"},
        {"code_challenge_method": "plain"},
    ):
        assert s.client.get("/oauth/authorize", params={**params, **bad}).status_code == 400
    assert s.client.get("/oauth/authorize", params=params).status_code == 200
    approval = {"query": urlencode(params), "validHours": 8}
    s.connect()
    for who in ["student", "agent"]:
        s.call(who, "/me/mcp-approval", "POST", approval, 403)
    response = s.call(role, "/me/mcp-approval", "POST", approval)
    callback = urlsplit(response["redirect"])
    assert callback.netloc == "127.0.0.1:48765"
    response_data = parse_qs(callback.query)
    assert response_data["state"] == [params["state"]]
    assert response_data["iss"] == [origin]
    exchange = {
        "client_id": client,
        "resource": resource,
        "redirect_uri": redirect,
        "code": response_data["code"][0],
        "grant_type": "authorization_code",
        "code_verifier": verifier,
    }
    for bad in (
        {"code_verifier": secrets.token_urlsafe(32)},
        {"client_id": "unknown"},
        {"resource": "https://other.invalid"},
        {"redirect_uri": redirect + "2"},
    ):
        assert s.client.post("/oauth/token", data={**exchange, **bad}).status_code == 400
    token = s.client.post("/oauth/token", data=exchange)
    assert token.status_code == 200
    assert s.client.post("/oauth/token", data=exchange).status_code == 400
    oauth = token.json()["access_token"]
    s.tokens["oauth"] = oauth
    s.call("oauth", "/me", status=401)

    def mcp(name, params, who="oauth", **extra):
        return s.client.post(
            "/mcp",
            headers={
                "Authorization": "Bearer " + s.tokens[who],
                "Accept": "application/json, text/event-stream",
                **extra,
            },
            json={"jsonrpc": "2.0", "id": 1, "method": name, "params": params},
        )

    for who in ("agent", "teacher", "student"):
        assert mcp("tools/list", {}, who).status_code == 401
    assert mcp("tools/list", {}, Origin="https://other.invalid").status_code == 403
    tools = mcp("tools/list", {}).json()["result"]["tools"]
    names = {t["name"] for t in tools}
    spec_url = "/admin-agent-openapi.json" if role == "admin" else "/agent-openapi.json"
    expected = {
        spec["operationId"]
        for path in s.call(None, spec_url)["paths"].values()
        for spec in path.values()
    }
    assert names == expected
    roster = mcp("tools/call", {"name": "classes", "arguments": {}}).json()["result"][
        "structuredContent"
    ]
    assert roster == s.call(role, "/classes")
    assert "approve_connector" not in names
    assert not names.intersection({"print_invitations", "print_cards", "issue_card", "reset_staff"})
    reading = {"title": "Field notes", "text": "We noticed three nests in the oak."}
    if role == "teacher":
        receipt = mcp(
            "tools/call",
            {
                "name": "create_passage",
                "arguments": {"body": reading, "Idempotency-Key": "field-notes"},
            },
        ).json()["result"]["structuredContent"]
        result = mcp(
            "tools/call", {"name": "get_passage", "arguments": {"passageId": receipt["id"]}}
        ).json()["result"]["structuredContent"]
        assert result == {**reading, **receipt}
    else:
        assert names.isdisjoint({"create_passage", "get_passage"})
    s.sql("UPDATE organization SET agent_ids_only=true")
    restricted = mcp("tools/call", {"name": "classes", "arguments": {}}).json()["result"][
        "structuredContent"
    ]
    assert "title" not in restricted["data"][0]
    limited = mcp("tools/list", {}).json()["result"]["tools"]
    assert {t["name"] for t in limited} < names
    assert {t["name"] for t in limited}.isdisjoint({"create_passage", "get_passage"})
    if role == "teacher":
        path = roster["data"][0]["id"]
        req = mcp(
            "tools/call", {"name": "request_cards", "arguments": {"classId": path, "body": {}}}
        ).json()
        assert req["result"]["structuredContent"] == {
            "count": roster["data"][0]["learnerCount"],
            "link": "/#cards=" + path,
        }
    else:
        req = mcp("tools/call", {"name": "request_invitations", "arguments": {"body": {}}}).json()
        assert req["result"]["structuredContent"] == {"count": 2, "link": "/#staff-invitations"}
    grant = next(r for r in s.call(role, "/me/agents")["data"] if "Local coach" in r["agentName"])
    s.call(role, "/me/agents/" + grant["id"], "DELETE", status=204)
    assert mcp("tools/list", {}).status_code == 401
