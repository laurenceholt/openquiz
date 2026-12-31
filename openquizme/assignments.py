"""Classroom writes share a transaction with the authorization check and audit event."""

import hashlib
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Response

from .auth import Teacher, missing
from .catalog import unpack
from .models import Assign, Assignment, Edit, FollowUp, Limit, Page, page

router = APIRouter(tags=["Assignments"])
TASK = """f.id, f.class_id AS "classId",f.title,f.status,f.version,
        f.created_at AS "createdAt", f.mode,
        f.opens_at AS "opensAt", f.max_attempts AS "maxAttempts",
        f.time_limit_minutes AS "timeLimitMinutes", f.score_release AS "scoreRelease",
        f.block_paste AS "blockPaste", f.shuffle_items AS "shuffleItems",f.read_aloud AS "readAloud" """
ASSIGNMENT = (
    "SELECT "
    + TASK
    + """, f.due_at AS "dueAt", f.closes_at AS "closesAt", f.auto_enroll AS "autoEnroll",f.whole_class AS "wholeClass", f.follow_up_for AS "followUpFor", f.quiz_revision_id AS "quizRevisionId", f.scores_released AS "scoresReleased", c.person_id AS "teacherId", c.agent_name AS "agentName",
    ARRAY(SELECT q.item_id FROM assessment_form_section_item q
          WHERE q.assignment_id=f.id AND q.allow_working ORDER BY sequence_number) AS "workingItemIds",
    ARRAY(SELECT r.learner_id FROM live_registration r
        JOIN organization_person_role m ON m.class_id=r.class_id AND m.person_id=r.learner_id AND m.active
        JOIN person p ON p.id=m.person_id AND p.active
        WHERE r.assignment_id=f.id ORDER BY r.learner_id) AS "learnerIds",
    ARRAY(SELECT q.item_id FROM assessment_form_section_item q WHERE q.assignment_id=f.id
          ORDER BY sequence_number) AS "itemIds"
    FROM assessment_form f JOIN credential c ON c.id=f.credential_id
    WHERE f.school_id=$1 AND f.class_id=$2"""
)


@router.get("/classes/{classId}/assignments")
async def assignments(
    classId: UUID,
    a: Teacher,
    learnerId: UUID | None = None,
    cursor: UUID | None = None,
    limit: Limit = 50,
) -> Page[Assignment]:
    """All assigned work in this class, optionally narrowed to a learner."""
    if learnerId:
        await a.require_student(classId, learnerId)
    rows = await a.db.fetch(
        ASSIGNMENT
        + """ AND ($3::uuid IS NULL OR EXISTS
        (SELECT 1 FROM live_registration WHERE assignment_id=f.id AND learner_id=$3))
        AND ($4::uuid IS NULL OR f.id>$4) ORDER BY f.id LIMIT $5""",
        a.school,
        classId,
        learnerId,
        cursor,
        limit + 1,
    )
    return page(rows, limit)


async def detail(a, class_id, assignment_id):
    a.resource = assignment_id
    row = await a.db.fetchrow(ASSIGNMENT + " AND f.id=$3", a.school, class_id, assignment_id)
    if not row:
        raise missing()
    return row


@router.get("/classes/{classId}/assignments/{assignmentId}")
async def get_assignment(classId: UUID, assignmentId: UUID, a: Teacher) -> Assignment:
    """Inspect the ordered items, current recipients and author of the assignment."""
    return await detail(a, classId, assignmentId)


async def plan(a, section, source, learner, *, lock=False):
    args = (a.school, section, source, learner)
    if lock and not await a.db.fetchval("SELECT lock_practice_source($1,$2,$3,$4)", *args):
        raise missing()
    result = await a.db.fetchval("SELECT practice_plan($1,$2,$3,$4,false)", *args)
    if not result:
        raise missing()
    return result


@router.get(
    "/classes/{classId}/assignments/{assignmentId}/follow-up", response_model_exclude_unset=True
)
async def follow_up(classId: UUID, assignmentId: UUID, learnerId: UUID, a: Teacher) -> FollowUp:
    """Preview up to three questions on missed primary standards after completion.

    To assign, POST the selected item IDs and followUpFor to this class's assignments.
    """
    a.resource = assignmentId
    await a.require_student(classId, learnerId)
    result = await plan(a, classId, assignmentId, learnerId)
    result["items"] = [unpack(i) for i in result["items"]]
    return result


@router.post(
    "/classes/{classId}/assignments",
    status_code=201,
    responses={200: {"model": Assignment, "description": "Prior assignment returned on retry."}},
)
async def assign(
    classId: UUID,
    cmd: Assign,
    a: Teacher,
    response: Response,
    key: Annotated[
        str,
        Header(
            alias="Idempotency-Key", min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:-]+$"
        ),
    ],
) -> Assignment:
    """Assign published revisions to one learner, a group, or today's whole roster.

    Send learnerIds OR wholeClass=true. The operation is atomic. Repeat with the same
    credential, class, key and body to recover the assignment's current state.
    """
    omit = {"followUpFor"} if cmd.followUpFor is None else set()
    if cmd.workingItemIds is None:
        omit.add("workingItemIds")
    if cmd.answerRelease is None:
        omit.add("answerRelease")
    if not cmd.autoEnroll:
        omit.add("autoEnroll")
    if cmd.readAloud:
        omit.add("readAloud")
    payload = cmd.model_dump_json(exclude=omit)
    if (
        cmd.quizRevisionId is None
        and cmd.workingItemIds is None
        and cmd.mode == "practice"
        and cmd.answerRelease is None
        and cmd.blockPaste
        and cmd.readAloud
        and not cmd.autoEnroll
        and not cmd.shuffleItems
        and not any(
            [cmd.opensAt, cmd.closesAt, cmd.maxAttempts, cmd.timeLimitMinutes, cmd.scoreRelease]
        )
    ):
        # Keep the v1 request hash for clients retrying pre-upgrade writes.
        payload = cmd.model_dump_json(
            include={"title", "learnerIds", "wholeClass", "itemIds", "dueAt"}
            | ({"followUpFor"} if cmd.followUpFor else set())
        )
    fingerprint = hashlib.sha256(classId.bytes + payload.encode()).digest()
    # Database uniqueness serializes simultaneous retries. Any later error rolls this back.
    form = await a.db.fetchval(
        """INSERT INTO assessment_form
        (school_id,class_id,title,due_at,credential_id,request_key,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (credential_id,request_key) DO NOTHING
        RETURNING id""",
        a.school,
        classId,
        cmd.title,
        cmd.dueAt,
        a.credential,
        key,
        fingerprint,
    )
    if not form:
        prior = await a.db.fetchrow(
            """SELECT id,request_hash FROM assessment_form
            WHERE credential_id=$1 AND request_key=$2""",
            a.credential,
            key,
        )
        if prior["request_hash"] != fingerprint:
            raise HTTPException(409, "This idempotency key was used for a different request")
        response.status_code = 200
        return await detail(a, classId, prior["id"])
    ids = cmd.itemIds
    if cmd.quizRevisionId:
        ids = await a.db.fetchval(
            "SELECT item_ids FROM quiz_revision WHERE school_id=$1 AND id=$2",
            a.school,
            cmd.quizRevisionId,
        )
        if not ids:
            raise missing()
    await a.db.execute(
        """UPDATE assessment_form SET quiz_revision_id=$2, mode=$3, opens_at=$4,
         closes_at=$5,time_limit_minutes=$6,max_attempts=$7,score_release=$8,
         block_paste=$9,shuffle_items=$10,read_aloud=$11,auto_enroll=$12,whole_class=$13,answer_release=$14 WHERE id=$1""",
        form,
        cmd.quizRevisionId,
        cmd.mode,
        cmd.opensAt,
        cmd.closesAt,
        cmd.timeLimitMinutes,
        1 if cmd.mode == "assessment" else cmd.maxAttempts,
        cmd.scoreRelease or ("complete" if cmd.mode == "assessment" else "immediate"),
        cmd.blockPaste,
        cmd.shuffleItems,
        cmd.readAloud,
        cmd.autoEnroll,
        cmd.wholeClass,
        cmd.answerRelease or ("closed" if cmd.mode == "assessment" else "question"),
    )
    if cmd.autoEnroll:
        await a.db.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 90473))", classId
        )
    learners = await a.db.fetch(
        """SELECT m.person_id FROM organization_person_role m
        JOIN person p ON m.person_id=p.id AND p.active
        WHERE m.school_id=$1 AND m.class_id=$2 AND m.role='student' AND m.active
        AND ($3::uuid[] IS NULL OR m.person_id=ANY($3)) FOR SHARE OF m,p""",
        a.school,
        classId,
        cmd.learnerIds,
    )
    if cmd.learnerIds and len(learners) != len(cmd.learnerIds):
        raise missing()
    if not learners:
        raise HTTPException(409, "This class has no active learners")
    if cmd.followUpFor:
        learner = learners[0]["person_id"]
        preview = await plan(a, classId, cmd.followUpFor, learner, lock=True)
        choices = {i["id"] for i in preview["items"]}
        if preview["status"] != "ready" or any(str(i) not in choices for i in ids):
            raise HTTPException(409, "Follow-up changed. Refresh the preview before assigning.")
        await a.db.execute(
            "UPDATE assessment_form SET follow_up_for=$2,follow_up_learner=$3 WHERE id=$1",
            form,
            cmd.followUpFor,
            learner,
        )
    items = await a.db.fetch(
        """SELECT i.id,i.item_type,k.release,k.standard_id,
        i.config @> '{"allowWorking":true}' AS wants_steps FROM assessment_item i
        JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
        WHERE i.school_id=$1 AND i.id=ANY($2::uuid[]) AND i.published
        AND (i.catalog_id IS NULL OR EXISTS(SELECT 1 FROM catalog_item c WHERE c.id=i.catalog_id AND c.published))
        AND k.review_status IN ('approved','demo') FOR SHARE OF i,k""",
        a.school,
        ids,
    )
    if len(items) != len(ids):
        raise missing()
    found = {r["id"]: r for r in items}
    eligible = {r["id"] for r in items if r["item_type"] != "WrittenResponse"}
    enabled = (
        {i for i in eligible if found[i]["wants_steps"]}
        if cmd.workingItemIds is None
        else set(cmd.workingItemIds)
    )
    if not enabled <= eligible:
        raise HTTPException(422, "Choose assigned, automatically scored questions for working.")
    await a.db.executemany(
        """INSERT INTO assessment_form_section_item
        (school_id,class_id,assignment_id,item_id,sequence_number,release,standard_id,allow_working)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)""",
        [
            (
                a.school,
                classId,
                form,
                i,
                n,
                found[i]["release"],
                found[i]["standard_id"],
                i in enabled,
            )
            for n, i in enumerate(ids, 1)
        ],
    )
    await a.db.executemany(
        """INSERT INTO assessment_registration
        (school_id,class_id,assignment_id,learner_id) VALUES ($1,$2,$3,$4)""",
        [(a.school, classId, form, r["person_id"]) for r in learners],
    )
    return await detail(a, classId, form)


@router.patch("/classes/{classId}/assignments/{assignmentId}")
async def edit_assignment(classId: UUID, assignmentId: UUID, cmd: Edit, a: Teacher) -> Assignment:
    """Rename, reschedule, cancel or reopen. Send the current version to avoid overwriting another edit."""
    a.resource = assignmentId
    dates = await a.db.fetchrow(
        "SELECT opens_at,closes_at,whole_class FROM assessment_form WHERE school_id=$1 AND class_id=$2 AND id=$3 AND version=$4 FOR UPDATE",
        a.school,
        classId,
        assignmentId,
        cmd.version,
    )
    if not dates:
        await detail(a, classId, assignmentId)
        raise HTTPException(409, "Assignment changed. Refresh before editing.")
    if cmd.autoEnroll and not dates["whole_class"]:
        raise HTTPException(422, "Automatic enrollment requires a whole-class assignment.")
    opens = cmd.opensAt if "opensAt" in cmd.model_fields_set else dates["opens_at"]
    closes = cmd.closesAt if "closesAt" in cmd.model_fields_set else dates["closes_at"]
    if opens and closes and opens >= closes:
        raise HTTPException(422, "Opening must precede closing.")
    updated = await a.db.fetchval(
        """UPDATE assessment_form SET opens_at=$9,closes_at=$10,title=COALESCE($5,title),
        auto_enroll=coalesce($11,auto_enroll),status=COALESCE($6,status),due_at=CASE WHEN $7 THEN $8 ELSE due_at END,version=version+1
        WHERE school_id=$1 AND class_id=$2 AND id=$3 AND version=$4 RETURNING id""",
        a.school,
        classId,
        assignmentId,
        cmd.version,
        cmd.title,
        cmd.status,
        "dueAt" in cmd.model_fields_set,
        cmd.dueAt,
        opens,
        closes,
        cmd.autoEnroll,
    )
    if not updated:
        await detail(a, classId, assignmentId)
        raise HTTPException(409, "Assignment changed. Refresh before editing.")
    return await detail(a, classId, assignmentId)
