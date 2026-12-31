"""Optional school SSO. The configured deployment selects the issuer and redirect."""

import os
import secrets
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from uuid import UUID

import asyncpg
from authlib.common.errors import AuthlibBaseError
from authlib.integrations.starlette_client import OAuth
from fastapi import APIRouter, HTTPException, Request, Response
from joserfc.errors import JoseError
from pydantic import Field, SecretStr

from .auth import Actor, digest, missing
from .local_identity import AccountName, Session, check_rate, revoke, session
from .models import Strict

try:
    from httpx2 import HTTPError
except ImportError:  # Authlib also supports the original httpx transport.
    from httpx import HTTPError


_PROVIDER_ERRORS = (
    AuthlibBaseError,
    HTTPError,
    JoseError,
    ValueError,
    TypeError,
    LookupError,
    RuntimeError,
    OSError,
)
router = APIRouter(tags=["School sign-in"])


@dataclass(frozen=True)
class Provider:
    issuer: str
    client_id: str
    secret: str = field(repr=False)
    redirect: str


class Available(Strict):
    enabled: bool


class Begin(Strict):
    schoolCode: AccountName


class Challenge(Strict):
    authorizationUrl: str
    proof: str


class Complete(Strict):
    code: SecretStr = Field(min_length=1, max_length=8192)
    state: str = Field(min_length=16, max_length=256)
    proof: SecretStr = Field(min_length=32, max_length=128)


class IdentityLink(Strict):
    subject: str = Field(min_length=1, max_length=255, pattern=r"^[!-~]+$")


def _url(value, local=False):
    if not isinstance(value, str) or "\\" in value or any(c.isspace() for c in value):
        return False
    parsed = urlsplit(value)
    return (
        parsed.hostname
        and parsed.username is None
        and not parsed.fragment
        and (
            parsed.scheme == "https"
            or (local and parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1"})
        )
    )


def _settings():
    config = Provider(
        *(
            os.getenv("OQ_OIDC_" + k, "")
            for k in ("ISSUER", "CLIENT_ID", "CLIENT_SECRET", "REDIRECT_URI")
        )
    )
    try:
        if (
            config.client_id
            and config.secret
            and _url(config.issuer)
            and _url(config.redirect, local=True)
            and not urlsplit(config.issuer).query
            and not urlsplit(config.redirect).query
        ):
            return config
    except ValueError:
        pass
    return None


def _configured():
    config = _settings()
    if not config:
        raise HTTPException(503, "School sign-in has not been configured")
    return config


async def _client(config):
    client = OAuth().register(
        name="school",
        client_id=config.client_id,
        client_secret=config.secret,
        server_metadata_url=config.issuer.rstrip("/") + "/.well-known/openid-configuration",
        client_kwargs={
            "scope": "openid",
            "code_challenge_method": "S256",
            "timeout": 8,
            "follow_redirects": False,
            "trust_env": False,
        },
    )
    metadata = await client.load_server_metadata()
    if metadata.get("issuer") != config.issuer or not all(
        _url(metadata.get(k)) for k in ("authorization_endpoint", "token_endpoint", "jwks_uri")
    ):
        raise ValueError("Invalid provider")
    # Keep signature verification independent from any user-supplied token headers.
    metadata.pop("jwks", None)
    metadata["id_token_signing_alg_values_supported"] = ["RS256", "ES256"]
    return client


@router.get("/auth/oidc")
async def oidc_config() -> Available:
    """Check whether the deployment has configured a school identity provider."""
    return Available(enabled=_settings() is not None)


@router.post("/auth/oidc/start")
async def oidc_start(request: Request, cmd: Begin) -> Challenge:
    """Store proof privately for this tab, then visit authorizationUrl to sign in."""
    config = _configured()
    pool = request.app.state.pool
    async with pool.acquire() as conn:
        await check_rate(request, conn)
        school = await conn.fetchval(
            "SELECT id FROM organization WHERE login_code=$1", cmd.schoolCode
        )
        if not school:
            raise HTTPException(401, "School sign-in unsuccessful")
    try:
        client = await _client(config)
        auth = await client.create_authorization_url(config.redirect)
    except _PROVIDER_ERRORS:
        # Provider exceptions may contain access tokens or other sensitive information.
        raise HTTPException(502, "School identity provider unavailable") from None
    proof = secrets.token_urlsafe(32)
    async with pool.acquire() as conn:
        await conn.execute("DELETE FROM oidc_login WHERE expires_at <= now()")
        await conn.execute(
            """INSERT INTO oidc_login
               (state_hash,proof_hash,school_id,issuer,client_id,redirect_uri,nonce,verifier)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)""",
            digest(auth["state"]),
            digest(proof),
            school,
            config.issuer,
            config.client_id,
            config.redirect,
            auth["nonce"],
            auth["code_verifier"],
        )
    return Challenge(authorizationUrl=auth["url"], proof=proof)


@router.post("/auth/oidc/finish")
async def oidc_finish(request: Request, cmd: Complete) -> Session:
    """Consume a five-minute challenge and sign in an explicitly linked roster member."""
    config = _configured()
    pool = request.app.state.pool
    denied = HTTPException(
        401, "School sign-in unsuccessful. Verify the account link and start again."
    )
    async with pool.acquire() as conn:
        await check_rate(request, conn)
        # Consume before exchanging the code, including if that exchange later fails.
        challenge = await conn.fetchrow(
            """DELETE FROM oidc_login WHERE state_hash=$1 AND proof_hash=$2 AND expires_at>now()
               AND issuer=$3 AND client_id=$4 AND redirect_uri=$5 RETURNING school_id,nonce,verifier""",
            digest(cmd.state),
            digest(cmd.proof.get_secret_value()),
            config.issuer,
            config.client_id,
            config.redirect,
        )
    if not challenge:
        raise denied
    try:
        client = await _client(config)
        token = await client.fetch_access_token(
            redirect_uri=config.redirect,
            code=cmd.code.get_secret_value(),
            code_verifier=challenge["verifier"],
            grant_type="authorization_code",
        )
        claims = await client.parse_id_token(
            token,
            nonce=challenge["nonce"],
            leeway=30,
            claims_options={"iss": {"essential": True, "value": config.issuer}},
        )
        if not claims or claims.get("nonce") != challenge["nonce"]:
            raise denied
        subject = IdentityLink(subject=claims["sub"]).subject
        audiences = claims["aud"] if isinstance(claims["aud"], list) else [claims["aud"]]
        if config.client_id not in audiences or (
            (len(audiences) > 1 or "azp" in claims) and claims.get("azp") != config.client_id
        ):
            raise denied
    except _PROVIDER_ERRORS:
        raise denied from None
    async with pool.acquire() as conn, conn.transaction():
        person = await conn.fetchrow(
            """SELECT p.school_id,p.id person_id,p.role,p.display_name,NULL::uuid class_id
               FROM person p JOIN oidc_identity i ON p.id=i.person_id
               WHERE i.school_id=$1 AND i.issuer=$2 AND i.subject=$3 AND p.active
               FOR SHARE OF p,i""",
            challenge["school_id"],
            config.issuer,
            subject,
        )
        if not person:
            raise denied
        return await session(conn, request, person, "school_sign_in")


async def _link_target(a, person):
    a.require("admin", personal=True)
    a.resource = person
    if not await a.db.fetchval(
        """SELECT id FROM person WHERE school_id=$1 AND id=$2 AND active
           AND (role!='admin' OR id=$3) FOR UPDATE""",
        a.school,
        person,
        a.person,
    ):
        raise missing()


@router.put("/admin/people/{personId}/oidc", status_code=204)
async def link_identity(a: Actor, personId: UUID, cmd: IdentityLink) -> Response:
    """A personal administrator links a member to a verified provider subject. Remove old links first."""
    await _link_target(a, personId)
    config = _configured()
    try:
        linked = await a.db.fetchval(
            """INSERT INTO oidc_identity(school_id,person_id,issuer,subject)
               VALUES ($1,$2,$3,$4) ON CONFLICT(person_id) DO UPDATE SET subject=excluded.subject
               WHERE oidc_identity.subject=$4 AND oidc_identity.issuer=$3 RETURNING person_id""",
            a.school,
            personId,
            config.issuer,
            cmd.subject,
        )
    except asyncpg.UniqueViolationError:
        linked = None
    if not linked:
        raise HTTPException(409, "Identity link conflict. Check the existing link first.")
    return Response(status_code=204)


@router.delete("/admin/people/{personId}/oidc", status_code=204)
async def unlink_identity(a: Actor, personId: UUID) -> Response:
    """Remove school sign-in and revoke sessions and agent grants for this person."""
    await _link_target(a, personId)
    if await a.db.fetchval(
        "DELETE FROM oidc_identity WHERE person_id=$1 RETURNING person_id", personId
    ):
        await revoke(a.db, personId)
    return Response(status_code=204)
