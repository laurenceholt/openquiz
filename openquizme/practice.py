from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import Field

from .assignments import TASK
from .auth import Actor, missing
from .catalog import unpack
from .math_render import is_math_subject
from .models import (
    Limit,
    Page,
    Practice,
    PracticeTask,
    ResponseValue,
    SavedDraft,
    Score,
    Strict,
    Submission,
    WithWorking,
    page,
)
from .scoring import score

router = APIRouter(tags=["Student practice"])
MINE = (
    "SELECT "
    + TASK
    + ',d.due_at AS "dueAt",d.closes_at AS "closesAt",d.run_number AS "runNumber"'
    + """, summary.total AS "itemCount", summary.answered AS "answeredCount",
          CASE WHEN d.can_score THEN summary.right_count END AS "correctCount", d.opened_at AS "startedAt",
          d.deadline, clock_timestamp() AS "serverNow",d.paused,d.extra_minutes AS "extraMinutes" FROM assessment_form f
    JOIN learner_delivery d ON d.assignment_id=f.id
    CROSS JOIN LATERAL (
        SELECT count(*) AS total, count(s.id) AS answered,
            count(s.id) FILTER(WHERE s.effective_score=1) AS right_count
        FROM assessment_form_section_item q
        LEFT JOIN reviewed_answer s ON s.assignment_id=q.assignment_id
          AND s.item_id=q.item_id AND s.learner_id=d.learner_id AND s.attempt_number=1
        WHERE q.assignment_id=f.id
    ) summary
    WHERE f.school_id=$1 AND f.class_id=$2 AND d.learner_id=$3 AND f.status='active'"""
)
SCORE = """id,item_id AS "itemId",assignment_id AS "assignmentId",
        submission_id AS "submissionId",attempt_number AS "attemptNumber",
        (score_value=1) AS correct,submitted_at AS "submittedAt" """


async def access_task(a, section, task, *, start=False, check=True):
    a.require("student")
    a.resource = task
    args = (a.school, section, task, a.person)
    if not await a.db.fetchval("SELECT lock_practice_source($1,$2,$3,$4)", *args):
        raise missing()
    if start:
        await a.db.execute(
            """UPDATE assessment_registration SET opened_at=clock_timestamp()
          WHERE assignment_id=$1 AND learner_id=$2 AND opened_at IS NULL""",
            task,
            a.person,
        )
    state = await a.db.fetchrow(
        """SELECT d.*,delivery_blocked(d) AS blocked FROM learner_delivery d
        WHERE assignment_id=$1 AND learner_id=$2""",
        task,
        a.person,
    )
    if not state:
        raise missing()
    if check and state["blocked"]:
        raise HTTPException(409, state["blocked"])
    return state


@router.post("/classes/{classId}/practice/{assignmentId}/start")
async def start_practice(classId: UUID, assignmentId: UUID, a: Actor) -> PracticeTask:
    """Start or resume. A second device never restarts a timed assignment."""
    await access_task(a, classId, assignmentId, start=True)
    return await a.db.fetchrow(MINE + " AND f.id=$4", a.school, classId, a.person, assignmentId)


def check_working(config, working):
    if working is not None and not config.get("allowWorking"):
        raise HTTPException(422, "This question does not accept separate working.")


class Draft(WithWorking):
    runNumber: int = Field(
        default=1,
        ge=1,
        description="Quiz run from practice detail. Increases only on a teacher restart.",
    )
    answer: ResponseValue
    version: int = Field(ge=0)


@router.put("/classes/{classId}/practice/{assignmentId}/drafts/{itemId}")
async def save_draft(
    classId: UUID, assignmentId: UUID, itemId: UUID, cmd: Draft, a: Actor
) -> SavedDraft:
    """Save partial work without scoring. Send version zero for the first draft."""
    state = await access_task(a, classId, assignmentId)
    if state["run_number"] != cmd.runNumber:
        raise HTTPException(409, "Your teacher restarted this assignment. Reopen it.")
    item = await a.db.fetchrow(
        """SELECT assigned_config(q.assignment_id,q.item_id,i.config) AS config FROM assessment_form_section_item q JOIN assessment_item i ON i.id=q.item_id
      WHERE q.assignment_id=$1 AND q.item_id=$2
      AND NOT EXISTS(SELECT FROM current_response WHERE assignment_id=$1 AND item_id=$2 AND learner_id=$3)""",
        assignmentId,
        itemId,
        a.person,
    )
    if not item:
        raise missing()
    check_working(item["config"], cmd.working)
    row = await a.db.fetchrow(
        """INSERT INTO response_draft(assignment_id,learner_id,item_id,answer,working)
       SELECT $1,$2,$3,$4,$6 WHERE $5::int=0 OR EXISTS(SELECT FROM response_draft WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3)
       ON CONFLICT(assignment_id,learner_id,item_id) DO UPDATE SET answer=excluded.answer,working=excluded.working,version=response_draft.version+1
       WHERE response_draft.version=$5 RETURNING item_id AS "itemId",answer,version,working""",
        assignmentId,
        a.person,
        itemId,
        cmd.answer,
        cmd.version,
        cmd.working,
    )
    if not row:
        raise HTTPException(409, "Your draft has changed on another device. Reopen the assignment.")
    return row


class Signal(Strict):
    kind: Literal["hidden", "returned", "paste_blocked", "fullscreen_exit"]


@router.post("/classes/{classId}/practice/{assignmentId}/signals")
async def session_signal(
    classId: UUID, assignmentId: UUID, cmd: Signal, a: Actor
) -> dict[str, bool]:
    """Record a student-visible session event. No page URLs or clipboard contents."""
    await access_task(a, classId, assignmentId)
    await a.db.execute(
        """INSERT INTO session_signal(assignment_id,learner_id,kind)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING""",
        assignmentId,
        a.person,
        cmd.kind,
    )
    return {"accepted": True}


@router.get("/classes/{classId}/practice")
async def practice_list(
    classId: UUID, a: Actor, cursor: UUID | None = None, limit: Limit = 50
) -> Page[PracticeTask]:
    """Student only. List my active assignments and first-answer counts, without roster details."""
    a.require("student")
    return page(
        await a.db.fetch(
            MINE
            + """ AND ($4::uuid IS NULL OR f.id>$4) AND ($6::uuid IS NULL OR f.id=$6)
        ORDER BY f.id LIMIT $5""",
            a.school,
            classId,
            a.person,
            cursor,
            limit + 1,
            a.bound_assignment,
        ),
        limit,
    )


@router.get("/classes/{classId}/practice/{assignmentId}", response_model_exclude_unset=True)
async def practice(classId: UUID, assignmentId: UUID, a: Actor) -> Practice:
    """Fetch the assigned, pinned revisions. Never include scoring keys or other learners."""
    a.require("student")
    a.resource = assignmentId
    state = await access_task(a, classId, assignmentId, check=False)
    task = await a.db.fetchrow(
        MINE + " AND f.id=$4 FOR SHARE OF f", a.school, classId, a.person, assignmentId
    )
    if not task:
        raise missing()
    if state["blocked"] and (task["itemCount"] != task["answeredCount"] or state["paused"]):
        raise HTTPException(409, state["blocked"])
    items = await a.db.fetch(
        """SELECT i.id,i.item_type AS "itemType",i.subject,i.stem,assigned_config(q.assignment_id,q.item_id,i.config) AS config,i.passage_id AS "passageId",coalesce(c.presentation,i.presentation) AS presentation,
        jsonb_path_query_array(i.authoring, '$.widgets[*] ? (@.kind == "table")') AS source_tables
        FROM assessment_form_section_item q JOIN assessment_item i ON q.item_id=i.id
        LEFT JOIN catalog_item c ON c.id=i.catalog_id
        WHERE q.assignment_id=$1 ORDER BY CASE WHEN $2::boolean THEN
        md5(coalesce(i.passage_id,q.item_id)::text||$3::text||$1::uuid::text) END, q.sequence_number""",
        assignmentId,
        state["shuffle_items"],
        str(a.person),
    )
    refs = {item["passageId"] for item in items if item["passageId"]}
    passages = (
        await a.db.fetch(
            "SELECT id,title,body FROM reading_passage WHERE school_id=$1 AND id=ANY($2::uuid[])",
            a.school,
            list(refs),
        )
        if refs
        else []
    )
    responses = await a.db.fetch(
        """SELECT item_id AS "itemId", raw_answer AS answer,
                  (SELECT working FROM assessment_item_response w WHERE w.id=reviewed_answer.id) AS working,
                  CASE WHEN $3::boolean THEN effective_score=1 END AS correct,
                  submitted_at AS "submittedAt"
           FROM reviewed_answer
           WHERE assignment_id=$1 AND learner_id=$2 AND attempt_number=1
           ORDER BY submitted_at,id""",
        assignmentId,
        a.person,
        state["can_score"],
    )
    drafts = await a.db.fetch(
        'SELECT item_id AS "itemId",answer,version,working FROM response_draft WHERE assignment_id=$1 AND learner_id=$2',
        assignmentId,
        a.person,
    )
    feedback = (
        await a.db.fetch(
            """SELECT item_id,feedback FROM reviewed_answer WHERE assignment_id=$1 AND learner_id=$2 AND attempt_number=1 AND feedback IS NOT NULL""",
            assignmentId,
            a.person,
        )
        if state["can_score"]
        else []
    )
    questions = [unpack(row) for row in items]
    for item in questions:
        if (
            item["itemType"] != "WrittenResponse"
            and not item["config"].get("allowWorking")
            and is_math_subject(item["subject"])
        ):
            item.pop("subject")
    return {
        **task,
        "blockPaste": state["block_paste"],
        "drafts": drafts,
        "feedback": {str(r["item_id"]): r["feedback"] for r in feedback},
        **(
            {"passages": {p["id"]: {"title": p["title"], "text": p["body"]} for p in passages}}
            if passages
            else {}
        ),
        "items": questions,
        "responses": responses,
        "answeredCount": len(responses),
        "correctCount": sum(x["correct"] for x in responses) if state["can_score"] else None,
    }


@router.post(
    "/classes/{classId}/practice/{assignmentId}/responses",
    status_code=201,
    responses={200: {"model": Score, "description": "Previous score on retry."}},
)
async def respond(
    classId: UUID, assignmentId: UUID, cmd: Submission, a: Actor, response: Response
) -> Score:
    """Submit my own answer. A new UUID identifies each try. Replay it for network retries."""
    a.require("student")
    a.resource = assignmentId
    state = await access_task(a, classId, assignmentId, check=False)
    if state["run_number"] != cmd.runNumber:
        raise HTTPException(409, "Your teacher restarted this assignment. Reopen it.")
    prior = await a.db.fetchrow(
        "SELECT "
        + SCORE.replace("score_value", "effective_score")
        + """,raw_answer,(SELECT working FROM assessment_item_response w WHERE w.id=reviewed_answer.id) AS working FROM reviewed_answer
      WHERE assignment_id=$1 AND learner_id=$2 AND submission_id=$3""",
        assignmentId,
        a.person,
        cmd.submissionId,
    )
    if prior:
        if (
            prior["raw_answer"] != cmd.answer
            or prior["itemId"] != cmd.itemId
            or prior["working"] != cmd.working
        ):
            raise HTTPException(409, "Submission ID already used")
        response.status_code = 200
        data = dict(prior)
        del data["raw_answer"], data["working"]
        if not state["can_score"]:
            data["correct"] = None
        return data
    if await a.db.fetchval(
        "SELECT 1 FROM assessment_item_response WHERE assignment_id=$1 AND learner_id=$2 AND submission_id=$3",
        assignmentId,
        a.person,
        cmd.submissionId,
    ):
        raise HTTPException(409, "Submission ID already used")
    if state["blocked"]:
        raise HTTPException(409, state["blocked"])
    if (
        state["max_attempts"] is not None
        and await a.db.fetchval(
            """SELECT count(*) FROM current_response WHERE
       assignment_id=$1 AND learner_id=$2 AND item_id=$3""",
            assignmentId,
            a.person,
            cmd.itemId,
        )
        >= state["max_attempts"]
    ):
        raise HTTPException(409, "No further attempts are available for this question.")
    item = await a.db.fetchrow(
        """SELECT i.item_type,i.stem,assigned_config(q.assignment_id,q.item_id,i.config) AS config,i.rubric FROM assessment_item i
        JOIN assessment_form_section_item q ON q.item_id=i.id
        WHERE q.assignment_id=$1 AND q.item_id=$2""",
        assignmentId,
        cmd.itemId,
    )
    if not item:
        raise missing()
    check_working(item["config"], cmd.working)
    try:
        correct = score(
            item["item_type"], item["config"], item["rubric"], cmd.answer, stem=item["stem"]
        )
    except (ZeroDivisionError, ValueError):
        cfg = item["config"]
        if cfg.get("input") == "algebra":
            raise HTTPException(
                422, "Type an " + cfg["mode"] + " using " + ", ".join(cfg["variables"]) + "."
            ) from None
        if "forms" in cfg:
            forms = {
                "integer": "whole number",
                "mixed": "mixed number",
                "fraction": "fraction",
                "decimal": "decimal",
            }
            hint = (
                "Type a number without units. Use a "
                + " or ".join(forms[f] for f in cfg["forms"])
                + "."
            )
            if "mixed" in cfg["forms"]:
                hint += " Use a space in a mixed number."
            raise HTTPException(422, hint) from None
        raise HTTPException(422, "Complete the response using the allowed format") from None
    await a.db.execute(
        """INSERT INTO assessment_participant_session(assignment_id,learner_id)
        VALUES ($1,$2) ON CONFLICT DO NOTHING""",
        assignmentId,
        a.person,
    )
    saved = await a.db.fetchrow(
        """INSERT INTO assessment_item_response
        (participant_session_id,assignment_id,learner_id,item_id,submission_id,raw_answer,score_value,run_number,working,attempt_number)
        SELECT id,$1,$2,$3,$4,$5,$6,$7,$8,(SELECT coalesce(max(attempt_number),0)+1 FROM current_response
          WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3)
        FROM assessment_participant_session WHERE assignment_id=$1 AND learner_id=$2
        RETURNING """
        + SCORE,
        assignmentId,
        a.person,
        cmd.itemId,
        cmd.submissionId,
        cmd.answer,
        int(correct),
        cmd.runNumber,
        cmd.working,
    )
    await a.db.execute(
        "DELETE FROM response_draft WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3",
        assignmentId,
        a.person,
        cmd.itemId,
    )
    if not state["can_score"]:
        return {**saved, "correct": None}
    return saved
