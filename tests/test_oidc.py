"""Simulated school identity provider. Validate signed ID tokens with the real OIDC library."""

import base64
import hashlib
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
from authlib.integrations.starlette_client import StarletteOAuth2App
from joserfc import jwt
from joserfc.jwk import RSAKey

ISSUER = "https://accounts.example.school"
REDIRECT = "https://open.example.school/sign-in"
SSO = "/auth/oidc"
ID = "open-quiz"


@pytest.fixture
def provider(monkeypatch, s):
    key = RSAKey.generate_key(parameters={"kid": "synthetic"})
    monkeypatch.setenv("OQ_OIDC_ISSUER", ISSUER)
    monkeypatch.setenv("OQ_OIDC_CLIENT_ID", ID)
    monkeypatch.setenv("OQ_OIDC_CLIENT_SECRET", "fake")
    monkeypatch.setenv("OQ_OIDC_REDIRECT_URI", REDIRECT)
    s.call("admin", "/admin/school", "PATCH", {"schoolCode": "maple"})
    calls = []
    overrides = {}

    async def metadata(self):
        self.server_metadata.update(
            issuer=ISSUER,
            authorization_endpoint=ISSUER + "/login",
            token_endpoint=ISSUER + "/token",
            jwks_uri=ISSUER + "/keys",
        )
        return self.server_metadata

    async def keys(self, **kwargs):
        return {"keys": [key.as_dict(private=False)]}

    async def exchange(self, redirect_uri, code, code_verifier, grant_type):
        calls.append(code)
        assert grant_type == "authorization_code" and redirect_uri == REDIRECT
        pkce = hashlib.sha256(code_verifier.encode()).digest()
        assert base64.urlsafe_b64encode(pkce).decode().rstrip("=") == query["code_challenge"][0]
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "sub": "learner-123",
            "aud": ID,
            "exp": now + 300,
            "iat": now,
            "nonce": query["nonce"][0],
            "email": "shared@example.school",
        }
        claims.update(overrides)
        return {
            "access_token": "irrelevant",
            "id_token": jwt.encode({"alg": "RS256", "kid": "synthetic"}, claims, key),
        }

    monkeypatch.setattr(StarletteOAuth2App, "load_server_metadata", metadata)
    monkeypatch.setattr(StarletteOAuth2App, "fetch_access_token", exchange)
    monkeypatch.setattr(StarletteOAuth2App, "fetch_jwk_set", keys)
    query = {}

    # Both HTTP stacks reach the same provider functions and PKCE assertions.
    # TypeScript's test process forwards only fixture requests through its pipes.
    async def mock_oidc(url, method, body):
        provider = SimpleNamespace(server_metadata={})
        if url == ISSUER + "/.well-known/openid-configuration":
            assert method == "GET"
            return await metadata(provider)
        if url == ISSUER + "/keys":
            assert method == "GET"
            return await keys(provider)
        assert method == "POST" and url == ISSUER + "/token"
        params = parse_qs(body, strict_parsing=True)
        assert all(len(values) == 1 for values in params.values())
        return await exchange(provider, **{k: values[0] for k, values in params.items()})

    monkeypatch.setattr(s.client, "mock_oidc", mock_oidc, raising=False)

    def start(headers=None):
        if headers:
            response = s.client.post(
                "/api/v1" + SSO + "/start", headers=headers, json={"schoolCode": "maple"}
            )
            assert response.status_code == 200
            result = response.json()
            assert "proof" not in result
            cookie = response.headers["set-cookie"]
            assert (
                cookie.startswith("__Host-oq-oidc=") and "HttpOnly" in cookie and "Secure" in cookie
            )
            headers["Cookie"] = cookie.split(";")[0]
        else:
            result = s.call(None, SSO + "/start", "POST", {"schoolCode": "maple"})
        url = urlsplit(result["authorizationUrl"])
        assert url.netloc == "accounts.example.school" and url.scheme == "https"
        query.update(parse_qs(url.query))
        assert query["code_challenge_method"] == ["S256"]
        assert query["scope"] == ["openid"] and query["response_type"] == ["code"]
        assert query["redirect_uri"] == [REDIRECT]
        if headers:
            return {"code": "one-time", "state": query["state"][0]}
        assert result["proof"] not in result["authorizationUrl"]
        return {"code": "one-time", "state": query["state"][0], "proof": result["proof"]}

    return start, calls, overrides


def test_disabled(s, monkeypatch):
    monkeypatch.delenv("OQ_OIDC_ISSUER", raising=False)
    assert s.call(None, SSO) == {"enabled": False}
    s.call(None, SSO + "/start", "POST", {"schoolCode": "missing"}, 503)


def test_oidc_binding_session_and_replay(s, provider):
    start, calls, _overrides = provider
    me = s.call("student", "/me")["personId"]
    assert s.call(None, SSO) == {"enabled": True}
    path = "/admin/people/" + me + "/oidc"
    link = {"subject": "learner-123"}
    s.call("teacher", path, "PUT", link, 403)
    s.call("admin", path, "PUT", link, 204)
    s.call("admin", path, "PUT", {"subject": "another-id"}, 409)
    s.call(
        "admin", "/admin/people/" + s.call("teacher", "/me")["personId"] + "/oidc", "PUT", link, 409
    )
    cmd = start()
    s.call(None, SSO + "/finish", "POST", {**cmd, "proof": "x" * 43}, 401)
    assert not calls
    session = s.call(None, SSO + "/finish", "POST", cmd)
    assert session["personId"] == me and session["role"] == "student"
    s.tokens["school"] = session["token"]
    s.call("school", "/me")
    s.call(None, SSO + "/finish", "POST", cmd, 401)
    assert len(calls) == 1
    s.call("admin", path, "DELETE", status=204)
    s.call("school", "/me", status=401)
    s.call(None, SSO + "/finish", "POST", start(), 401)


def test_provider_claims_and_expiry(s, provider):
    start, calls, overrides = provider
    me = s.call("student", "/me")["personId"]
    s.call("admin", "/admin/people/" + me + "/oidc", "PUT", {"subject": "learner-123"}, 204)
    cmd = start()
    s.sql("UPDATE oidc_login SET expires_at=now() - interval '1 hour'")
    s.call(None, SSO + "/finish", "POST", cmd, 401)
    assert not calls
    for k, v in {
        "iss": "https://wrong.example",
        "nonce": "wrong",
        "exp": 10,
        "aud": "wrong",
        "sub": "unlinked",
    }.items():
        overrides.clear()
        overrides[k] = v
        cmd = start()
        s.call(None, SSO + "/finish", "POST", cmd, 401)
    assert len(calls) == 5


def test_browser_keeps_the_sso_proof_and_session_out_of_page_scripts(s, provider):
    import os

    if os.getenv("OQ_TYPESCRIPT") != "1":
        pytest.skip("School service")
    start, _, _ = provider
    me = s.call("student", "/me")["personId"]
    s.call("admin", "/admin/people/" + me + "/oidc", "PUT", {"subject": "learner-123"}, 204)
    h = {"X-Open-Quiz-Browser": "start", "Origin": str(s.client.base_url).rstrip("/")}
    cmd = start(h)
    path = "/api/v1" + SSO + "/finish"
    assert (
        s.client.post(
            path, headers={k: v for k, v in h.items() if k != "Cookie"}, json=cmd
        ).status_code
        == 401
    )
    r = s.client.post(path, headers=h, json=cmd)
    assert r.status_code == 200 and "token" not in r.json()
    assert r.json()["personId"] == me
    assert len(r.headers.get_list("set-cookie")) == 2
    assert s.client.post(path, headers=h, json=cmd).status_code == 401
