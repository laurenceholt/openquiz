"""Delivery controls, first-answer grid and component evidence."""

import asyncio
from typing import Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime, Field

from .assignments import detail
from .auth import Teacher, missing
from .models import Strict

router = APIRouter(tags=["Classroom"])
ROOT = "/classes/{classId}/assignments/{assignmentId}"


@router.get(ROOT + "/grid")
async def response_grid(classId: UUID, assignmentId: UUID, a: Teacher) -> dict:
    """First answers by learner and question, including original and adjusted scores. Interruptions are observations only."""
    a.resource = assignmentId
    data = await a.db.fetchval("SELECT class_grid($1,$2,$3)", a.school, classId, assignmentId)
    if not data:
        raise missing()
    return data


@router.get(ROOT + "/events", response_class=StreamingResponse, include_in_schema=False)
async def grid_events(classId: UUID, assignmentId: UUID, a: Teacher, request: Request):
    """SSE invalidations only. The grid itself is always fetched through the authorized route."""
    await detail(a, classId, assignmentId)

    async def events():
        # Never retain the request transaction or its authorization locks while waiting.
        signal = asyncio.Event()

        def invalidate(conn, pid, channel, value):
            if value == str(assignmentId):
                signal.set()

        connection = await asyncpg.connect(request.app.state.database_url)
        try:
            await connection.add_listener("oq_grid", invalidate)
            yield "event: ready\ndata: ready\n\n"
            while True:
                try:
                    await asyncio.wait_for(signal.wait(), timeout=30)
                except TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                signal.clear()
                if not await connection.fetchval(
                    """SELECT 1 FROM credential c JOIN person p ON p.id=c.person_id AND p.active
                    JOIN organization_person_role m ON m.person_id=p.id AND m.active AND m.class_id=$2
                    WHERE c.id=$1 AND c.revoked_at IS NULL AND c.expires_at>now()""",
                    a.credential,
                    classId,
                ):
                    return
                yield "event: change\ndata: change\n\n"
        finally:
            await asyncio.shield(connection.close(timeout=3))

    return StreamingResponse(
        events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"}
    )


class Accommodation(Strict):
    closesAt: AwareDatetime | None = Field(
        default=None,
        description="Personal submission cutoff. Send null for the class cutoff. The timer still applies.",
    )
    dueAt: AwareDatetime | None = Field(
        default=None, description="Personal due date. Send null to use the class due date."
    )
    extraMinutes: int | None = Field(default=None, ge=0, le=1440)
    allowPaste: bool | None = None
    paused: bool | None = None


@router.patch(ROOT + "/learners/{learnerId}")
async def adjust_delivery(
    classId: UUID, assignmentId: UUID, learnerId: UUID, cmd: Accommodation, a: Teacher
) -> dict:
    """Set a due date, pause access, allow paste or add minutes for one student. Pausing does not extend deadlines."""
    await a.require_student(classId, learnerId)
    a.resource = assignmentId
    row = await a.db.fetchrow(
        """UPDATE assessment_registration SET extra_minutes=coalesce($5,extra_minutes),
    allow_paste=coalesce($6,allow_paste),paused=coalesce($7,paused),
    due_at=CASE WHEN $8 THEN $9 ELSE due_at END,
    closes_at=CASE WHEN $10 THEN $11 ELSE closes_at END
    WHERE school_id=$1 AND class_id=$2 AND assignment_id=$3 AND learner_id=$4 AND NOT removed
    RETURNING extra_minutes AS "extraMinutes",allow_paste AS "allowPaste",paused""",
        a.school,
        classId,
        assignmentId,
        learnerId,
        cmd.extraMinutes,
        cmd.allowPaste,
        cmd.paused,
        "dueAt" in cmd.model_fields_set,
        cmd.dueAt,
        "closesAt" in cmd.model_fields_set,
        cmd.closesAt,
    )
    if not row:
        raise missing()
    return dict(row)


@router.post(ROOT + "/release-scores")
async def release_scores(classId: UUID, assignmentId: UUID, a: Teacher) -> dict:
    """Release withheld scores to learners. Once released the results cannot be recalled."""
    a.resource = assignmentId
    if not await a.db.fetchval(
        """UPDATE assessment_form SET scores_released=true,
       version=version+CASE WHEN scores_released THEN 0 ELSE 1 END
       WHERE school_id=$1 AND class_id=$2 AND id=$3 AND status='active' RETURNING id""",
        a.school,
        classId,
        assignmentId,
    ):
        raise missing()
    await a.db.execute(
        "UPDATE assessment_registration SET awaiting_release=false WHERE assignment_id=$1 AND NOT removed AND awaiting_release",
        assignmentId,
    )
    return {"scoresReleased": True}


class Mark(Strict):
    feedback: (
        Literal["check_units", "check_sign", "read_again", "show_steps", "try_again", "well_done"]
        | None
    ) = None
    override: Literal[0, 1] | None = None
    points: float | None = Field(
        default=None,
        ge=0,
        description="Teacher-only points for a written response on the TypeScript school service.",
    )


@router.put(ROOT + "/reviews/{responseId}")
async def review_response(
    classId: UUID, assignmentId: UUID, responseId: UUID, cmd: Mark, a: Teacher
) -> dict:
    """Agents can adjust scores. Only personal teachers can change fixed feedback. Send {} to restore the automatic score."""
    if cmd.points is not None:
        raise HTTPException(422, "Written marking requires the TypeScript school service.")
    if a.agent and cmd.feedback is not None:
        raise HTTPException(403, "Only a signed-in teacher can select student feedback.")
    a.resource = responseId
    row = await a.db.fetchrow(
        """SELECT r.learner_id,r.score_value FROM current_response r JOIN assessment_form f
        ON f.id=r.assignment_id WHERE f.school_id=$1 AND f.class_id=$2 AND f.id=$3 AND r.id=$4 AND r.attempt_number=1
        FOR UPDATE OF r""",
        a.school,
        classId,
        assignmentId,
        responseId,
    )
    if not row:
        raise missing()
    await a.require_student(classId, row["learner_id"])
    feedback = cmd.feedback
    if a.agent:
        feedback = await a.db.fetchval(
            "SELECT feedback FROM reviewed_answer WHERE id=$1", responseId
        )
    await a.db.execute(
        "INSERT INTO response_review(response_id,author,feedback,override_value) VALUES($1,$2,$3,$4)",
        responseId,
        a.credential,
        feedback,
        cmd.override,
    )
    return {
        "responseId": str(responseId),
        "feedback": feedback,
        "correct": bool(row["score_value"] if cmd.override is None else cmd.override),
    }


@router.get("/classes/{classId}/components/progress")
async def component_evidence(
    classId: UUID,
    a: Teacher,
    learnerId: UUID | None = None,
    componentId: UUID | None = None,
    assignmentId: UUID | None = None,
) -> dict:
    """Count first answers per explicitly tagged Learning Component, family, learner and assignment. No inferred mastery."""
    if learnerId:
        await a.require_student(classId, learnerId)
    if assignmentId:
        await detail(a, classId, assignmentId)
    rows = await a.db.fetch(
        """WITH observed AS (
      SELECT DISTINCT ON (x.release,x.component_id,r.assignment_id,r.learner_id,i.family_id)
       x.release,x.component_id,r.learner_id,i.family_id,r.submitted_at,r.effective_score
       FROM reviewed_answer r JOIN assessment_item i ON i.id=r.item_id
       JOIN assessment_form f ON f.id=r.assignment_id
       JOIN item_learning_component x ON x.item_id=r.item_id
       JOIN person p ON p.id=r.learner_id AND p.active
       JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=f.class_id AND m.active
       WHERE f.school_id=$1 AND f.class_id=$2 AND ($3::uuid IS NULL OR r.learner_id=$3)
       AND ($4::uuid IS NULL OR x.component_id=$4) AND ($5::uuid IS NULL OR f.id=$5) AND r.attempt_number=1
       ORDER BY x.release,x.component_id,r.assignment_id,r.learner_id,i.family_id,r.submitted_at,r.id)
      SELECT o.release,o.component_id AS "componentId",c.description,count(*) AS "firstAttempts",
         count(DISTINCT family_id) AS "distinctFamilies",count(DISTINCT learner_id) AS "learnerCount",
         sum(effective_score) AS "firstCorrect", max(submitted_at) AS "lastAttemptAt"
      FROM observed o JOIN learning_component c ON c.release=o.release AND c.id=o.component_id
      GROUP BY o.release,o.component_id,c.description ORDER BY o.release,o.component_id""",
        a.school,
        classId,
        learnerId,
        componentId,
        assignmentId,
    )
    return {"data": [dict(r) for r in rows], "nextCursor": None}
