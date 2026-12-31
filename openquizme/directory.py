"""School directory for administrators and their authorized clients."""

from typing import Annotated, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import AwareDatetime, Field, model_validator

from .auth import Actor, missing
from .google_classroom import router as classroom
from .local_identity import AccountName, revoke
from .local_identity import router as human
from .models import Limit, Page, Strict, Title, page
from .oidc import router as oidc
from .oneroster import router as roster

router = APIRouter()
router.include_router(human)
router.include_router(oidc)
router.include_router(roster)
router.include_router(classroom)
admin = APIRouter(tags=["School administration"])

ADMIN_OPERATIONS = frozenset(
    {
        "identity",
        "assignments",
        "get_assignment",
        "response_grid",
        "class_progress",
        "learner_progress",
        "attempts",
        "classes",
        "teachers",
        "add_teacher",
        "remove_teacher",
        "school_profile",
        "update_school",
        "list_people",
        "create_person",
        "update_person",
        "directory_classes",
        "import_case",
        "case_crosswalk",
        "create_class",
        "update_class",
        "class_roster",
        "enroll_learner",
        "withdraw_learner",
        "admin_activity",
        "import_oneroster",
        "import_google_classroom",
    }
)

External = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[^\s\x00]+$")]
Member = Literal["student", "teacher"]


class School(Strict):
    id: UUID
    name: str
    schoolCode: str | None


class SchoolUpdate(Strict):
    name: Title | None = None
    schoolCode: AccountName | None = None

    @model_validator(mode="after")
    def change(self):
        if self.name is None and self.schoolCode is None:
            raise ValueError("Supply name or schoolCode")
        return self


class PersonInput(Strict):
    displayName: Title
    role: Member
    externalId: External


class PersonUpdate(Strict):
    displayName: Title | None = None
    active: bool | None = Field(default=None, strict=True)

    @model_validator(mode="after")
    def change(self):
        if self.displayName is None and self.active is None:
            raise ValueError("Supply displayName or active")
        return self


class DirectoryEntry(Strict):
    id: UUID
    role: Member
    displayName: str
    externalId: str | None
    googleId: str | None
    active: bool


class SectionTitle(Strict):
    title: Title
    subject: Title


class SectionInput(SectionTitle):
    externalId: External


class SectionInfo(SectionTitle):
    id: UUID
    externalId: str | None
    googleId: str | None


class AdminEvent(Strict):
    id: int
    occurredAt: AwareDatetime
    personId: UUID
    role: Literal["admin", "teacher", "student"]
    delegated: bool
    agentName: str | None
    action: str
    classId: UUID | None
    resourceId: UUID | None
    outcome: int
    requestId: UUID


@admin.get("/admin/school")
async def school_profile(a: Actor) -> School:
    """Read the current school and staff login code."""
    a.require("admin")
    return await a.db.fetchrow(
        'SELECT id,name,login_code AS "schoolCode" FROM organization WHERE id=$1', a.school
    )


@admin.patch("/admin/school")
async def update_school(a: Actor, cmd: SchoolUpdate) -> School:
    """Update a school name or sign-in code. Changing a code requires a human administrator."""
    a.require("admin", personal=cmd.schoolCode is not None)
    a.resource = a.school
    try:
        return await a.db.fetchrow(
            """UPDATE organization SET name=coalesce($2,name),
            login_code=coalesce($3,login_code) WHERE id=$1 RETURNING id,name,login_code AS "schoolCode" """,
            a.school,
            cmd.name,
            cmd.schoolCode,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "School code unavailable") from None


_PERSON = 'p.id,p.display_name AS "displayName",p.role,p.external_id AS "externalId",p.google_id AS "googleId",p.active'
_CLASS = 'c.id,c.title,c.subject,c.external_id AS "externalId",c.google_id AS "googleId"'


@admin.get("/admin/people")
async def list_people(
    a: Actor,
    role: Member | None = None,
    active: bool | None = None,
    externalId: External | None = None,
    googleId: External | None = None,
    cursor: UUID | None = None,
    limit: Limit = 50,
) -> Page[DirectoryEntry]:
    """Find teachers and learners, including inactive ones. Prefer stable IDs to names."""
    a.require("admin")
    rows = await a.db.fetch(
        f"""SELECT {_PERSON} FROM person p WHERE p.school_id=$1 AND p.role!='admin'
        AND ($2::text IS NULL OR p.role=$2) AND ($3::bool IS NULL OR p.active=$3)
        AND ($4::text IS NULL OR p.external_id=$4) AND ($5::uuid IS NULL OR p.id>$5) AND ($7::text IS NULL OR p.google_id=$7)
        ORDER BY p.id LIMIT $6""",
        a.school,
        role,
        active,
        externalId,
        cursor,
        limit + 1,
        googleId,
    )
    return page(rows, limit)


@admin.post("/admin/people")
async def create_person(a: Actor, cmd: PersonInput) -> DirectoryEntry:
    """Register a learner or teacher with a stable school-local external ID. Exact retries are safe."""
    a.require("admin")
    row = await a.db.fetchrow(
        f"""INSERT INTO person AS p(school_id,display_name,role,external_id)
        VALUES($1,$2,$3,$4) ON CONFLICT(school_id,external_id) DO NOTHING RETURNING {_PERSON}""",
        a.school,
        cmd.displayName,
        cmd.role,
        cmd.externalId,
    )
    if not row:
        row = await a.db.fetchrow(
            f"""SELECT {_PERSON} FROM person p WHERE p.school_id=$1 AND p.external_id=$2
            AND p.role=$3 AND p.display_name=$4 FOR SHARE""",
            a.school,
            cmd.externalId,
            cmd.role,
            cmd.displayName,
        )
        if not row:
            raise HTTPException(
                409, "External ID already belongs to another record. Review before updating."
            )
    a.resource = row["id"]
    return row


@admin.patch("/admin/people/{personId}")
async def update_person(a: Actor, personId: UUID, cmd: PersonUpdate) -> DirectoryEntry:
    """Rename or deactivate a person. Deactivation ends sessions, grants, local logins and memberships."""
    a.require("admin")
    a.resource = personId
    row = await a.db.fetchrow(
        f"""UPDATE person AS p SET display_name=coalesce($3,p.display_name),
        active=coalesce($4,p.active) WHERE p.school_id=$1 AND p.id=$2 AND p.role!='admin'
        RETURNING {_PERSON}""",
        a.school,
        personId,
        cmd.displayName,
        cmd.active,
    )
    if not row:
        raise missing()
    if not row["active"]:
        await a.db.execute(
            "UPDATE organization_person_role SET active=false WHERE person_id=$1", personId
        )
        await a.db.execute("DELETE FROM learner_card WHERE person_id=$1", personId)
        await a.db.execute("DELETE FROM oidc_identity WHERE person_id=$1", personId)
        await a.db.execute("DELETE FROM local_account WHERE person_id=$1", personId)
        await revoke(a.db, personId)
    return row


@admin.get("/admin/classes")
async def directory_classes(
    a: Actor,
    externalId: External | None = None,
    googleId: External | None = None,
    cursor: UUID | None = None,
    limit: Limit = 50,
) -> Page[SectionInfo]:
    """Look up school sections by external ID, including duplicate class titles."""
    a.require("admin")
    records = await a.db.fetch(
        f"""SELECT {_CLASS} FROM course_section c WHERE c.school_id=$1 AND c.archived_at IS NULL
        AND ($2::text IS NULL OR c.external_id=$2) AND ($3::uuid IS NULL OR c.id>$3) AND ($5::text IS NULL OR c.google_id=$5)
        ORDER BY c.id LIMIT $4""",
        a.school,
        externalId,
        cursor,
        limit + 1,
        googleId,
    )
    return page(records, limit)


@admin.post("/admin/classes")
async def create_class(a: Actor, cmd: SectionInput) -> SectionInfo:
    """Create a section. Use a unique external ID per school and academic term."""
    a.require("admin")
    row = await a.db.fetchrow(
        f"""INSERT INTO course_section AS c(school_id,title,subject,external_id)
        VALUES($1,$2,$3,$4) ON CONFLICT(school_id,external_id) WHERE archived_at IS NULL DO NOTHING RETURNING {_CLASS}""",
        a.school,
        cmd.title,
        cmd.subject,
        cmd.externalId,
    )
    if not row:
        row = await a.db.fetchrow(
            f"""SELECT {_CLASS} FROM course_section c WHERE c.school_id=$1 AND c.archived_at IS NULL AND c.external_id=$2
            AND c.title=$3 AND c.subject=$4 FOR SHARE""",
            a.school,
            cmd.externalId,
            cmd.title,
            cmd.subject,
        )
        if not row:
            raise HTTPException(409, "External ID already belongs to a different class")
    a.resource = row["id"]
    return row


@admin.patch("/admin/classes/{classId}")
async def update_class(a: Actor, classId: UUID, cmd: SectionTitle) -> SectionInfo:
    """Change class descriptors without replacing its ID or assignments."""
    a.require("admin")
    a.resource = classId
    return await a.db.fetchrow(
        f"""UPDATE course_section AS c SET title=$3,subject=$4
        WHERE c.school_id=$1 AND c.id=$2 RETURNING {_CLASS}""",
        a.school,
        classId,
        cmd.title,
        cmd.subject,
    )


@admin.get("/admin/classes/{classId}/roster")
async def class_roster(
    a: Actor, classId: UUID, cursor: UUID | None = None, limit: Limit = 50
) -> Page[DirectoryEntry]:
    """Return current class membership, including stable roster IDs and roles."""
    a.require("admin")
    rows = await a.db.fetch(
        f"""SELECT {_PERSON} FROM person p
        JOIN organization_person_role m ON m.person_id=p.id
        WHERE p.school_id=$1 AND m.class_id=$2 AND m.active AND p.active
        AND ($3::uuid IS NULL OR p.id>$3) ORDER BY p.id LIMIT $4""",
        a.school,
        classId,
        cursor,
        limit + 1,
    )
    return page(rows, limit)


async def set_learner(a, section, learner, active):
    a.require("admin")
    a.resource = learner
    if not await a.db.fetchval(
        """SELECT id FROM person
        WHERE school_id=$1 AND id=$2 AND active AND role='student' FOR SHARE""",
        a.school,
        learner,
    ):
        raise missing()
    await a.db.execute(
        """INSERT INTO organization_person_role(school_id,class_id,person_id,role,active)
        VALUES($1,$2,$3,'student',$4) ON CONFLICT(class_id,person_id) DO UPDATE SET active=excluded.active""",
        a.school,
        section,
        learner,
        active,
    )
    if not active:
        await a.db.execute(
            "DELETE FROM learner_card WHERE class_id=$1 AND person_id=$2", section, learner
        )
        await revoke(a.db, learner, section)
    return Response(status_code=204)


@admin.put("/admin/classes/{classId}/learners/{learnerId}", status_code=204)
async def enroll_learner(a: Actor, classId: UUID, learnerId: UUID) -> Response:
    """Enroll an active student in this school. Prior assignments retain their original recipients."""
    return await set_learner(a, classId, learnerId, True)


@admin.delete("/admin/classes/{classId}/learners/{learnerId}", status_code=204)
async def withdraw_learner(a: Actor, classId: UUID, learnerId: UUID) -> Response:
    """Withdraw a learner, invalidating this class's card and active card sessions."""
    return await set_learner(a, classId, learnerId, False)


@admin.get("/admin/activity")
async def admin_activity(
    a: Actor,
    personId: UUID | None = None,
    role: Literal["admin", "teacher", "student"] | None = None,
    delegated: bool | None = None,
    agentName: Annotated[str, Query(min_length=1, max_length=180, pattern=r"^[^\x00]+$")]
    | None = None,
    action: Annotated[str, Query(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_]+$")]
    | None = None,
    classId: UUID | None = None,
    requestId: UUID | None = None,
    outcome: Annotated[int, Query(ge=100, le=599)] | None = None,
    start: AwareDatetime | None = None,
    until: AwareDatetime | None = None,
    cursor: Annotated[int, Query(ge=0, le=9223372036854775807)] = 0,
    limit: Limit = 50,
) -> Page[AdminEvent]:
    """Read school activity across all roles, including delegated calls and authenticated denials.

    All filters are exact. Start is inclusive, until exclusive. Use action=admin_activity
    to include audit reads themselves. Entries omit credential identifiers and student answers.
    """
    a.require("admin")
    if start and until and start >= until:
        raise HTTPException(422, "The end must follow the start")
    events = await a.db.fetch(
        """SELECT e.id,e.occurred_at AS "occurredAt",c.person_id AS "personId",p.role,
        (c.agent_name IS NOT NULL) AS delegated,c.agent_name AS "agentName",e.action,
        e.class_id AS "classId",
        CASE WHEN e.action NOT IN ('approve_agent','disconnect') THEN e.resource_id END AS "resourceId",
        e.outcome,e.request_id AS "requestId"
        FROM audit_event e JOIN credential c ON c.id=e.credential_id JOIN person p ON p.id=c.person_id
        WHERE e.school_id=$1 AND e.id>$2
        AND ($3::uuid IS NULL OR c.person_id=$3)
        AND ($4::text IS NULL OR p.role=$4)
        AND ($5::bool IS NULL OR (c.agent_name IS NOT NULL)=$5)
        AND ($6::text IS NULL OR c.agent_name=$6)
        AND (($7::text IS NULL AND e.action!='admin_activity') OR e.action=$7)
        AND ($8::uuid IS NULL OR e.class_id=$8)
        AND ($9::uuid IS NULL OR e.request_id=$9)
        AND ($10::int IS NULL OR e.outcome=$10)
        AND ($11::timestamptz IS NULL OR e.occurred_at >= $11)
        AND ($12::timestamptz IS NULL OR e.occurred_at < $12)
        ORDER BY e.id LIMIT $13""",
        a.school,
        cursor,
        personId,
        role,
        delegated,
        agentName,
        action,
        classId,
        requestId,
        outcome,
        start,
        until,
        limit + 1,
    )
    return page(events, limit)


router.include_router(admin)
