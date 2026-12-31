"""LTI 1.3 resource links for existing students and explicitly assigned work."""

import json
import os
import re
import secrets
import time
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlencode, urlsplit
from uuid import UUID

import asyncpg
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from pydantic import Field, SecretStr

from .auth import Actor, Teacher, digest, missing
from .local_identity import Session, check_rate, session
from .models import Strict
from .oidc import IdentityLink, _url

router = APIRouter(tags=["LTI 1.3"])
CLAIM = "https://purl.imsglobal.org/spec/lti/claim/"
LEARNER = "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"
PERSON = "/admin/people/{personId}/lti"
RESOURCE = "/classes/{classId}/assignments/{assignmentId}/lti"


@dataclass(frozen=True)
class Platform:
    school: UUID
    issuer: str
    client: str
    deployment: str
    authorization: str
    launch: str
    player: str
    keys: KeySet

    @property
    def registration(self):
        return digest(json.dumps([str(self.school), self.issuer, self.client, self.deployment]))


def configured(school=None):
    """The operator pins the public keys and URLs. No networking or discovery from messages."""
    try:
        env = {
            k: os.environ["OQ_LTI_" + k]
            for k in (
                "SCHOOL_ID",
                "ISSUER",
                "CLIENT_ID",
                "DEPLOYMENT_ID",
                "AUTH_URL",
                "LAUNCH_URL",
                "PLAYER_URL",
                "JWKS",
            )
        }
        keys = json.loads(env["JWKS"])["keys"]
        if not isinstance(keys, list) or not keys or len({key["kid"] for key in keys}) != len(keys):
            raise ValueError
        for key in keys:
            if not (
                key.get("kty") == "RSA"
                and key.get("alg", "RS256") == "RS256"
                and key.get("use", "sig") == "sig"
                and isinstance(key["kid"], str)
                and key["kid"]
                and not (key.keys() & {"d", "p", "q", "dp", "dq", "qi", "oth"})
            ):
                raise ValueError
        platform = Platform(
            UUID(env["SCHOOL_ID"]),
            env["ISSUER"],
            env["CLIENT_ID"],
            env["DEPLOYMENT_ID"],
            env["AUTH_URL"],
            env["LAUNCH_URL"],
            env["PLAYER_URL"],
            KeySet.import_key_set({"keys": keys}),
        )
        if not all(
            _url(url) and not urlsplit(url).query
            for url in (platform.issuer, platform.authorization, platform.launch, platform.player)
        ):
            raise ValueError
        if (
            urlsplit(platform.launch).netloc != urlsplit(platform.player).netloc
            or not re.fullmatch(r"[!-~]{1,255}", platform.deployment)
            or not re.fullmatch(r"[!-~]{1,255}", platform.client)
        ):
            raise ValueError
        if school and platform.school != school:
            raise missing()
        return platform
    except (KeyError, ValueError, JoseError, TypeError, AttributeError, IndexError):
        raise HTTPException(503, "LTI platform registration unavailable.") from None


class ResourceLink(Strict):
    resourceLinkId: str = Field(min_length=1, max_length=255, pattern=r"^[!-~]+$")


class Redeem(Strict):
    code: SecretStr = Field(min_length=32, max_length=128)


class LaunchSession(Session):
    assignmentId: UUID


async def linked_person(a, person):
    a.require("admin", personal=True)
    a.resource = person
    p = configured(a.school)
    if not await a.db.fetchval(
        """SELECT id FROM person WHERE school_id=$1 AND id=$2
        AND role='student' AND active FOR SHARE""",
        a.school,
        person,
    ):
        raise missing()
    return p


@router.put(PERSON, status_code=204)
async def link_lti_student(a: Actor, personId: UUID, cmd: IdentityLink) -> Response:
    """Personal administrator links a learner to an explicit platform subject."""
    p = await linked_person(a, personId)
    try:
        saved = await a.db.fetchval(
            """INSERT INTO lti_identity(school_id,registration,subject,person_id)
          VALUES($1,$2,$3,$4) ON CONFLICT(registration,subject) DO UPDATE SET person_id=excluded.person_id
          WHERE lti_identity.person_id=excluded.person_id RETURNING person_id""",
            a.school,
            p.registration,
            cmd.subject,
            personId,
        )
    except asyncpg.UniqueViolationError:
        saved = None
    if not saved:
        raise HTTPException(409, "LTI identity already linked. Check the existing link first.")
    return Response(status_code=204)


@router.delete(PERSON, status_code=204)
async def unlink_lti_student(a: Actor, personId: UUID) -> Response:
    """Remove a linked platform identity and stop its LTI sessions."""
    p = await linked_person(a, personId)
    await a.db.execute(
        "DELETE FROM lti_identity WHERE registration=$1 AND person_id=$2", p.registration, personId
    )
    await a.db.execute(
        "DELETE FROM lti_handoff WHERE registration=$1 AND person_id=$2", p.registration, personId
    )
    await a.db.execute(
        """UPDATE credential SET revoked_at=now() WHERE person_id=$1
        AND bound_assignment_id IS NOT NULL AND revoked_at IS NULL""",
        personId,
    )
    return Response(status_code=204)


@router.put(RESOURCE, status_code=204)
async def link_lti_resource(
    a: Teacher, classId: UUID, assignmentId: UUID, cmd: ResourceLink
) -> Response:
    """Bind this class assignment to a stable resource link ID from the configured LMS."""
    a.resource = assignmentId
    p = configured(a.school)
    if not await a.db.fetchval(
        """SELECT id FROM assessment_form WHERE school_id=$1 AND
         class_id=$2 AND id=$3 AND status='active' FOR SHARE""",
        a.school,
        classId,
        assignmentId,
    ):
        raise missing()
    try:
        saved = await a.db.fetchval(
            """INSERT INTO lti_resource(school_id,registration,resource_id,class_id,assignment_id)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(registration,resource_id) DO UPDATE SET assignment_id=excluded.assignment_id
          WHERE lti_resource.assignment_id=excluded.assignment_id RETURNING assignment_id""",
            a.school,
            p.registration,
            cmd.resourceLinkId,
            classId,
            assignmentId,
        )
    except asyncpg.UniqueViolationError:
        saved = None
    if not saved:
        raise HTTPException(409, "Resource already linked. Check the existing link first.")
    return Response(status_code=204)


@router.delete(RESOURCE, status_code=204)
async def unlink_lti_resource(a: Teacher, classId: UUID, assignmentId: UUID) -> Response:
    """Remove the assignment link and end the associated LTI sessions."""
    a.resource = assignmentId
    p = configured(a.school)
    link = await a.db.fetchval(
        """DELETE FROM lti_resource WHERE registration=$1
      AND class_id=$2 AND assignment_id=$3 RETURNING resource_id""",
        p.registration,
        classId,
        assignmentId,
    )
    if link:
        await a.db.execute(
            "DELETE FROM lti_handoff WHERE registration=$1 AND assignment_id=$2",
            p.registration,
            assignmentId,
        )
        await a.db.execute(
            """UPDATE credential SET revoked_at=now() WHERE bound_assignment_id=$1
               AND revoked_at IS NULL""",
            assignmentId,
        )
    return Response(status_code=204)


def denied():
    return HTTPException(
        401, "LTI launch unsuccessful. Check the learner and resource links, then start again."
    )


async def fields(request):
    if request.method == "GET":
        params = request.query_params.multi_items()
    else:
        if (
            request.headers.get("content-type", "").split(";", 1)[0].strip()
            != "application/x-www-form-urlencoded"
        ):
            raise HTTPException(415, "Expected an application/x-www-form-urlencoded body.")
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > 65536:
                raise HTTPException(413, "LTI message too large.")
            data.extend(chunk)
        try:
            params = parse_qsl(
                data.decode(),
                keep_blank_values=True,
                strict_parsing=True,
                max_num_fields=25,
                errors="strict",
            )
        except ValueError:
            raise denied() from None
    if len(params) != len(dict(params)) or any(len(v) > 32768 for _, v in params):
        raise denied()
    return dict(params)


def cookie(token):
    return "__Host-oq-lti-" + digest(token).hex()[:24]


def redirect(url, token):
    proof = secrets.token_urlsafe(32)
    out = RedirectResponse(url, status_code=303, headers={"Referrer-Policy": "no-referrer"})
    out.set_cookie(
        cookie(token), proof, secure=True, httponly=True, path="/", samesite="none", max_age=300
    )
    return out, digest(proof)


async def initiate(request):
    p = configured()
    params = await fields(request)
    if not (
        params.get("iss") == p.issuer
        and params.get("login_hint")
        and params.get("target_link_uri") == p.launch
        and params.get("client_id", p.client) == p.client
        and params.get("lti_deployment_id", p.deployment) == p.deployment
    ):
        raise denied()
    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    query = {
        "scope": "openid",
        "response_type": "id_token",
        "client_id": p.client,
        "redirect_uri": p.launch,
        "login_hint": params["login_hint"],
        "state": state,
        "response_mode": "form_post",
        "nonce": nonce,
        "prompt": "none",
    }
    if "lti_message_hint" in params:
        query["lti_message_hint"] = params["lti_message_hint"]
    response, proof = redirect(p.authorization + "?" + urlencode(query), state)
    async with request.app.state.pool.acquire() as db:
        await check_rate(request, db)
        await db.execute("DELETE FROM lti_challenge WHERE expires_at<=now()")
        await db.execute("DELETE FROM lti_handoff WHERE expires_at<=now()")
        await db.execute(
            """INSERT INTO lti_challenge(state_hash,registration,proof_hash,nonce)
                 VALUES($1,$2,$3,$4)""",
            digest(state),
            p.registration,
            proof,
            nonce,
        )
    return response


@router.get("/lti/login", status_code=303)
async def lti_login(request: Request) -> Response:
    """Begin an LMS-initiated OIDC launch using the registered platform and target."""
    return await initiate(request)


@router.post("/lti/login", status_code=303)
async def lti_login_post(request: Request) -> Response:
    """Begin an LMS-initiated OIDC launch using URL-encoded form parameters."""
    return await initiate(request)


def verify(raw, p, nonce):
    try:
        token = jwt.decode(raw, p.keys, algorithms=["RS256"])
        claims = token.claims
        if (
            not isinstance(claims, dict)
            or not isinstance(token.header.get("kid"), str)
            or not token.header["kid"]
            or token.header.keys() & {"jwk", "jku", "x5u"}
        ):
            raise denied()
        jwt.JWTClaimsRegistry(
            leeway=15,
            iss={"essential": True, "value": p.issuer},
            exp={"essential": True},
            iat={"essential": True},
        ).validate(claims)
        aud = claims.get("aud")
        audiences = aud if isinstance(aud, list) else [aud]
        roles = claims.get(CLAIM + "roles")
        resource = claims[CLAIM + "resource_link"]["id"]
        if not (
            claims["iss"] == p.issuer
            and audiences
            and all(isinstance(s, str) for s in audiences)
            and p.client in audiences
            and (len(audiences) == 1 or "azp" in claims)
            and claims.get("azp", p.client) == p.client
            and claims.get("nonce") == nonce
            and type(claims["iat"]) is int
            and type(claims["exp"]) is int
            and time.time() - 315 < claims["iat"] <= time.time() + 15
            and claims["exp"] > claims["iat"]
            and claims.get(CLAIM + "message_type") == "LtiResourceLinkRequest"
            and claims.get(CLAIM + "version") == "1.3.0"
            and claims.get(CLAIM + "target_link_uri") == p.launch
            and claims.get(CLAIM + "deployment_id") == p.deployment
            and isinstance(roles, list)
            and LEARNER in roles
        ):
            raise denied()
        return IdentityLink(subject=claims["sub"]).subject, ResourceLink(
            resourceLinkId=resource
        ).resourceLinkId
    except (
        JoseError,
        LookupError,
        ValueError,
        TypeError,
        AttributeError,
        ArithmeticError,
        RecursionError,
    ):
        raise denied() from None


async def registered(db, p, subject, resource):
    record = await db.fetchrow(
        """SELECT p.id AS person_id,p.school_id,p.display_name,p.role,
        m.class_id,r.assignment_id,now()+interval '2 hours' AS valid_until
        FROM lti_identity i JOIN person p ON p.id=i.person_id
        JOIN lti_resource r ON r.registration=i.registration AND r.school_id=i.school_id
        JOIN assessment_registration a ON a.assignment_id=r.assignment_id AND a.learner_id=p.id
        JOIN assessment_form f ON f.id=r.assignment_id
        JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=r.class_id
        WHERE i.school_id=$1 AND i.registration=$2 AND i.subject=$3 AND r.resource_id=$4
          AND f.status='active' AND p.active AND p.role='student' AND m.active AND m.role='student'
        FOR SHARE OF i,p,r,a,f,m""",
        p.school,
        p.registration,
        subject,
        resource,
    )
    if not record:
        raise denied()
    return record


@router.post("/lti/launch", status_code=303)
async def lti_launch(request: Request) -> Response:
    """Verify a signed LMS form_post and hand the same browser a single-use launch code."""
    p = configured()
    params = await fields(request)
    state = params.get("state", "")
    proof = request.cookies.get(cookie(state))
    if not proof or "id_token" not in params:
        raise denied()
    async with request.app.state.pool.acquire() as db:
        await check_rate(request, db)
        nonce = await db.fetchval(
            """DELETE FROM lti_challenge WHERE state_hash=$1 AND registration=$2
              AND proof_hash=$3 AND expires_at>now() RETURNING nonce""",
            digest(state),
            p.registration,
            digest(proof),
        )
        if not nonce:
            raise denied()
        subject, resource = verify(params["id_token"], p, nonce)
        async with db.transaction():
            learner = await registered(db, p, subject, resource)
            code = secrets.token_urlsafe(32)
            response, binding = redirect(p.player + "#lti=" + code, code)
            response.delete_cookie(cookie(state), secure=True, httponly=True, samesite="none")
            await db.execute(
                """INSERT INTO lti_handoff
               (code_hash,registration,proof_hash,person_id,assignment_id,subject,resource_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7)""",
                digest(code),
                p.registration,
                binding,
                learner["person_id"],
                learner["assignment_id"],
                subject,
                resource,
            )
            return response


@router.post("/lti/redeem")
async def lti_redeem(request: Request, cmd: Redeem, response: Response) -> LaunchSession:
    """Exchange a one-minute browser-bound code for one student's assignment-scoped session."""
    p = configured()
    code = cmd.code.get_secret_value()
    proof = request.cookies.get(cookie(code))
    if not proof:
        raise denied()
    async with request.app.state.pool.acquire() as db:
        await check_rate(request, db)
        prior = await db.fetchrow(
            """DELETE FROM lti_handoff WHERE code_hash=$1 AND registration=$2
            AND proof_hash=$3 AND expires_at>now() RETURNING *""",
            digest(code),
            p.registration,
            digest(proof),
        )
        if not prior:
            raise denied()
        async with db.transaction():
            record = await registered(db, p, prior["subject"], prior["resource_id"])
            if any(record[k] != prior[k] for k in ("person_id", "assignment_id")):
                raise denied()
            login = await session(db, request, record, "lti_resource_launch")
            await db.execute(
                "UPDATE credential SET bound_assignment_id=$2 WHERE digest=$1",
                digest(login.token),
                record["assignment_id"],
            )
            response.delete_cookie(cookie(code), secure=True, httponly=True, samesite="none")
            return LaunchSession(**login.model_dump(), assignmentId=record["assignment_id"])
