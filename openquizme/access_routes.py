from uuid import UUID

from fastapi import APIRouter, HTTPException, Response

from .auth import Actor, Teacher, issue, missing
from .models import (
    ApproveAgent,
    Audit,
    Class,
    Connection,
    Identity,
    Limit,
    NewConnection,
    Page,
    Person,
    page,
)

router = APIRouter(tags=["People and authority"])


@router.get("/me")
async def identity(a: Actor) -> Identity:
    """Inspect the effective human principal and whether this is a delegated call."""
    return await a.db.fetchrow(
        """SELECT c.school_id AS "schoolId",person_id AS "personId",
        coalesce(c.delegated_role,p.role) AS role,c.id AS "credentialId",agent_name AS "agentName",expires_at AS "expiresAt"
        FROM credential c JOIN person p ON p.id=c.person_id WHERE c.id=$1""",
        a.credential,
    )


@router.get("/classes")
async def classes(a: Actor, cursor: UUID | None = None, limit: Limit = 50) -> Page[Class]:
    """List current classes. School admins can see all their school's sections."""
    rows = await a.db.fetch(
        """SELECT id,title,subject,CASE WHEN $4 THEN (
          SELECT count(*) FROM organization_person_role m
          JOIN person p ON p.id=m.person_id AND p.active
          WHERE m.school_id=c.school_id AND m.class_id=c.id AND m.role='student' AND m.active
        ) END AS "learnerCount" FROM course_section c WHERE school_id=$1 AND archived_at IS NULL
        AND ($2 OR EXISTS (SELECT 1 FROM organization_person_role m
             WHERE m.class_id=c.id AND m.person_id=$3 AND m.active))
        AND ($5::uuid IS NULL OR id>$5) AND ($7::uuid IS NULL OR c.id=$7) ORDER BY id LIMIT $6""",
        a.school,
        a.role == "admin",
        a.person,
        a.role != "student",
        cursor,
        limit + 1,
        a.bound_class,
    )
    return page(rows, limit)


@router.get("/admin/teachers")
async def teachers(
    a: Actor, classId: UUID | None = None, cursor: UUID | None = None, limit: Limit = 50
) -> Page[Person]:
    """Admin only. Filter the school directory to a particular class."""
    a.require("admin")
    if classId:
        await a.check_class(classId)
    rows = await a.db.fetch(
        """SELECT id,display_name AS "displayName" FROM person p
        WHERE school_id=$1 AND active AND role='teacher' AND ($2::uuid IS NULL OR
        EXISTS (SELECT 1 FROM organization_person_role m WHERE m.person_id=p.id
          AND m.class_id=$2 AND m.active)) AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4""",
        a.school,
        classId,
        cursor,
        limit + 1,
    )
    return page(rows, limit)


async def set_class(a, class_id, teacher_id, active):
    a.require("admin")
    a.resource = teacher_id
    if not await a.db.fetchval(
        """SELECT id FROM person WHERE id=$1 AND school_id=$2
       AND active AND role='teacher' FOR SHARE""",
        teacher_id,
        a.school,
    ):
        raise missing()
    await a.db.execute(
        """INSERT INTO organization_person_role(school_id,class_id,person_id,role,active)
        VALUES ($1,$2,$3,'teacher',$4)
        ON CONFLICT(class_id,person_id) DO UPDATE SET active=excluded.active""",
        a.school,
        class_id,
        teacher_id,
        active,
    )
    return Response(status_code=204)


@router.put("/admin/classes/{classId}/teachers/{teacherId}", status_code=204)
async def add_teacher(classId: UUID, teacherId: UUID, a: Actor) -> Response:
    """Grant the teacher and their connected agents access to this class."""
    return await set_class(a, classId, teacherId, True)


@router.delete("/admin/classes/{classId}/teachers/{teacherId}", status_code=204)
async def remove_teacher(classId: UUID, teacherId: UUID, a: Actor) -> Response:
    """Remove classroom authority for the teacher and all their agents."""
    return await set_class(a, classId, teacherId, False)


def personal_staff(a):
    if a.agent is not None or a.role not in ("teacher", "admin"):
        raise HTTPException(403, "Agent connections require a personal staff account")


@router.post("/me/agents", status_code=201)
async def approve_agent(cmd: ApproveAgent, a: Actor) -> NewConnection:
    """A teacher or school administrator delegates their own role. The token is returned once."""
    personal_staff(a)
    grant = await issue(a.db, a.school, a.person, cmd.validHours, cmd.agentName.strip())
    a.resource = grant["id"]
    return grant


@router.get("/me/agents")
async def connections(a: Actor, cursor: UUID | None = None, limit: Limit = 50) -> Page[Connection]:
    """List unexpired, connected agents for the signed-in staff member."""
    personal_staff(a)
    rows = await a.db.fetch(
        """SELECT id,agent_name AS "agentName",expires_at AS "expiresAt"
        FROM credential WHERE person_id=$1 AND school_id=$2 AND agent_name IS NOT NULL
        AND revoked_at IS NULL AND expires_at>now() AND ($3::uuid IS NULL OR id>$3)
        ORDER BY id LIMIT $4""",
        a.person,
        a.school,
        cursor,
        limit + 1,
    )
    return page(rows, limit)


@router.delete("/me/agents/{agentId}", status_code=204)
async def disconnect(agentId: UUID, a: Actor) -> Response:
    """Revoke the connection. Previous assignments stay in place."""
    personal_staff(a)
    a.resource = agentId
    found = await a.db.fetchval(
        """UPDATE credential SET revoked_at=coalesce(revoked_at,now())
        WHERE id=$1 AND person_id=$2 AND school_id=$3 AND agent_name IS NOT NULL RETURNING id""",
        agentId,
        a.person,
        a.school,
    )
    if not found:
        raise missing()
    return Response(status_code=204)


@router.get("/classes/{classId}/learners")
async def learners(
    classId: UUID, a: Teacher, cursor: UUID | None = None, limit: Limit = 50
) -> Page[Person]:
    """Read the active roster for assignment targeting."""
    rows = await a.db.fetch(
        """SELECT p.id,display_name AS "displayName" FROM person p
        JOIN organization_person_role m ON m.person_id=p.id AND m.active
        WHERE m.class_id=$1 AND p.school_id=$2 AND p.active AND p.role='student'
        AND ($3::uuid IS NULL OR p.id>$3) ORDER BY p.id LIMIT $4""",
        classId,
        a.school,
        cursor,
        limit + 1,
    )
    return page(rows, limit)


@router.get("/classes/{classId}/activity")
async def activity(classId: UUID, a: Teacher, cursor: int = 0, limit: Limit = 50) -> Page[Audit]:
    """Read successful classroom actions, including who performed a delegated write."""
    rows = await a.db.fetch(
        """SELECT e.id,e.request_id AS "requestId",e.occurred_at AS "occurredAt",
        c.person_id AS "teacherId",c.agent_name AS "agentName",e.credential_id AS "credentialId",
        e.action,e.resource_id AS "resourceId",e.outcome FROM audit_event e
        JOIN credential c ON c.id=e.credential_id JOIN person p ON p.id=c.person_id
        WHERE e.class_id=$1 AND e.school_id=$2 AND e.id>$3 AND e.outcome BETWEEN 200 AND 299
        AND p.role='teacher' AND e.action IN ('assign','edit_assignment')
        ORDER BY e.id LIMIT $4""",
        classId,
        a.school,
        cursor,
        limit + 1,
    )
    return page(rows, limit)
