"""The only classroom ACL is the active roster. An agent borrows its owner's identity."""

import hashlib
import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

import asyncpg
from fastapi import Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

bearer = HTTPBearer(
    auto_error=False, description="Personal or delegated opaque credential for this installation"
)


def digest(token: str):
    return hashlib.sha256(token.encode()).digest()


async def issue(db, school, person, hours, name=None):
    token = secrets.token_urlsafe(32)
    row = await db.fetchrow(
        """INSERT INTO credential(school_id,person_id,digest,agent_name,expires_at)
        VALUES($1,$2,$3,$4,now()+make_interval(hours=>$5))
        RETURNING id,agent_name AS "agentName",expires_at AS "expiresAt" """,
        school,
        person,
        digest(token),
        name,
        hours,
    )
    return {**row, "token": token}


def missing():
    return HTTPException(404, "Resource not found in your current class or school")


@dataclass
class Access:
    db: asyncpg.Connection
    school: UUID
    person: UUID
    role: str
    credential: UUID
    agent: str | None
    resource: UUID | None = None
    bound_class: UUID | None = None
    bound_assignment: UUID | None = None

    def require(self, role, *, personal=False):
        if self.role != role or (personal and self.agent is not None):
            raise HTTPException(
                403, "This operation requires a different role or a personal credential"
            )

    async def check_class(self, class_id: UUID):
        if self.bound_class is not None and self.bound_class != class_id:
            raise missing()
        if self.role == "admin":
            ok = await self.db.fetchval(
                "SELECT id FROM course_section WHERE school_id=$1 AND id=$2 FOR SHARE",
                self.school,
                class_id,
            )
        else:
            ok = await self.db.fetchval(
                """SELECT class_id FROM organization_person_role
                WHERE school_id=$1 AND class_id=$2 AND person_id=$3 AND active FOR SHARE""",
                self.school,
                class_id,
                self.person,
            )
        if not ok:
            raise missing()

    async def require_student(self, class_id, learner_id):
        if not await self.db.fetchval(
            """SELECT m.person_id FROM organization_person_role m
            JOIN person p ON p.id=m.person_id WHERE m.school_id=$1 AND class_id=$2
            AND person_id=$3 AND m.role='student' AND m.active AND p.active FOR SHARE OF p,m""",
            self.school,
            class_id,
            learner_id,
        ):
            raise missing()


async def access(
    request: Request,
    response: Response,
    header: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> AsyncIterator[Access]:
    invalid = HTTPException(
        401, "Sign in again or reconnect the agent", headers={"WWW-Authenticate": "Bearer"}
    )
    if not header or len(header.credentials) > 512:
        raise invalid
    async with request.app.state.pool.acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """SELECT c.school_id,c.person_id,coalesce(c.delegated_role,p.role) AS role,c.id,c.agent_name,c.bound_class_id,c.bound_assignment_id
                FROM credential c JOIN person p ON p.id=c.person_id
                WHERE c.digest=$1 AND c.mcp_resource IS NULL AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
                AND p.active AND (c.delegated_role IS DISTINCT FROM 'admin' OR p.role='admin') AND (c.agent_name IS NULL OR p.role IN ('teacher','admin'))
                AND (c.bound_class_id IS NULL OR EXISTS(
                    SELECT 1 FROM organization_person_role m
                    WHERE m.person_id=p.id AND m.class_id=c.bound_class_id AND m.active AND m.role='student'
                )) FOR SHARE OF c,p""",
                digest(header.credentials),
            )
            if not row:
                raise invalid
            a = Access(
                conn,
                row["school_id"],
                row["person_id"],
                row["role"],
                row["id"],
                row["agent_name"],
                bound_class=row["bound_class_id"],
                bound_assignment=row["bound_assignment_id"],
            )
            try:
                section = (
                    UUID(request.path_params["classId"])
                    if "classId" in request.path_params
                    else None
                )
            except ValueError:
                raise missing()

            async def log(status):
                await conn.execute(
                    """INSERT INTO audit_event
                (request_id,school_id,credential_id,class_id,resource_id,action,outcome)
                VALUES($1,$2,$3,$4,$5,$6,$7)""",
                    request.state.request_id,
                    a.school,
                    a.credential,
                    section,
                    a.resource,
                    request.scope["route"].name,
                    status,
                )

            # Savepoint prevents rejected writes from committing with their denial log.
            try:
                async with conn.transaction():
                    if a.role == "admin" and request.method not in {"GET", "HEAD"}:
                        # Serialize directory changes, including additive roster import decisions.
                        await conn.execute(
                            "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,53147))",
                            a.school,
                        )
                    if section is not None:
                        await a.check_class(section)
                    if (
                        a.bound_assignment
                        and request.scope["route"].name
                        not in {"identity", "classes", "logout", "practice_list"}
                        and request.path_params.get("assignmentId") != str(a.bound_assignment)
                    ):
                        raise missing()
                    yield a
                    await log(response.status_code or request.scope["route"].status_code or 200)
            except RequestValidationError as exc:
                await log(422)
                failure = exc
            except HTTPException as exc:
                await log(exc.status_code)
                failure = exc
            else:
                failure = None
        if failure:
            raise failure


Actor = Annotated[Access, Depends(access, scope="function")]


async def teaching(a: Actor):
    a.require("teacher")
    # Without any active class the bank is unavailable, even to an unexpired agent.
    if not await a.db.fetchval(
        """SELECT 1 FROM organization_person_role
        WHERE school_id=$1 AND person_id=$2 AND active LIMIT 1 FOR SHARE""",
        a.school,
        a.person,
    ):
        raise HTTPException(403, "No assigned classes")
    return a


Teacher = Annotated[Access, Depends(teaching, scope="function")]
