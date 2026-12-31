"""Evidence at the approved primary standard. No KC mastery inference."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AwareDatetime

from .auth import Teacher, missing
from .models import Attempt, LearnerProgress, Limit, Page, Progress, ProgressPage

router = APIRouter(tags=["Evidence"])


async def filters(
    classId: UUID,
    a: Teacher,
    assignmentId: UUID | None = None,
    standardId: UUID | None = None,
    start: AwareDatetime | None = None,
    until: AwareDatetime | None = None,
    cursor: str | None = Query(None, max_length=250),
    limit: Limit = 50,
):
    if start and until and start >= until:
        raise HTTPException(422, "The end must follow the start")
    if assignmentId and not await a.db.fetchval(
        """SELECT id FROM assessment_form
       WHERE school_id=$1 AND class_id=$2 AND id=$3""",
        a.school,
        classId,
        assignmentId,
    ):
        raise missing()
    return (a.school, classId, assignmentId, standardId, start, until, cursor, limit + 1)


Filters = Annotated[tuple, Depends(filters, scope="function")]

# Rank BEFORE the time filter so yesterday's retry is never today's first result.
EVIDENCE = """WITH ranked AS (
    SELECT r.*,i.family_id,q.standard_id,d.code,q.release,NOT (p.active AND m.active) AS withdrawn,
    row_number() OVER(PARTITION BY r.assignment_id,r.learner_id,i.family_id
                      ORDER BY r.submitted_at,r.id) AS family_try
    FROM reviewed_answer r
    JOIN assessment_form_section_item q ON q.assignment_id=r.assignment_id AND q.item_id=r.item_id
    JOIN assessment_item i ON i.id=r.item_id
    JOIN competency_definition d ON d.id=q.standard_id AND d.release=q.release
    JOIN organization_person_role m ON m.person_id=r.learner_id AND m.class_id=q.class_id AND m.role='student'
    JOIN person p ON p.id=r.learner_id
    WHERE q.school_id=$1 AND q.class_id=$2
    AND ($3::uuid IS NULL OR q.assignment_id=$3)
    AND ($9::uuid IS NULL OR r.learner_id=$9)
), evidence AS (
    SELECT * FROM ranked WHERE ($4::uuid IS NULL OR standard_id=$4)
    AND ($5::timestamptz IS NULL OR submitted_at>=$5)
    AND ($6::timestamptz IS NULL OR submitted_at<$6)
) """


def paginate(rows, params):
    size = params[7] - 1
    public = [dict(r) for r in rows[:size]]
    for r in public:
        del r["sort_key"]
    return {"data": public, "nextCursor": rows[size - 1]["sort_key"] if len(rows) > size else None}


async def history_member(a, section, student):
    if not await a.db.fetchval(
        """SELECT 1 FROM organization_person_role
        WHERE school_id=$1 AND class_id=$2 AND person_id=$3 AND role='student'""",
        a.school,
        section,
        student,
    ):
        raise missing()


async def summarize(a, params, learner, individual):
    if learner:
        await history_member(a, params[1], learner)
    detail = 'learner_id AS "learnerId",bool_or(withdrawn) AS withdrawn,' if individual else ""
    group = ",learner_id" if individual else ""
    suffix = "||'/'||learner_id::text" if individual else ""
    rows = await a.db.fetch(
        EVIDENCE
        + f""", rollup AS (
        SELECT {detail} standard_id AS "standardId",code AS "standardCode",release,
        count(DISTINCT learner_id) AS "learnerCount",count(DISTINCT family_id) AS "distinctFamilies",
        count(*) FILTER(WHERE family_try=1) AS "firstAttempts",
        count(*) FILTER(WHERE family_try=1 AND effective_score=1) AS "firstCorrect",
        count(*) AS attempts,sum(effective_score) AS correct,max(submitted_at) AS "lastAttemptAt",
        release||'/'||standard_id::text{suffix} AS sort_key
        FROM evidence WHERE release<>'variant-labels-v1' GROUP BY standard_id,code,release{group}
    ), limited AS (
        SELECT * FROM rollup WHERE ($7::text IS NULL OR sort_key>$7) ORDER BY sort_key LIMIT $8
    ) SELECT limited.*,total.unaligned FROM (
        SELECT count(*) AS unaligned FROM evidence WHERE id IS NOT NULL AND release='variant-labels-v1'
    ) total LEFT JOIN limited ON true ORDER BY sort_key""",
        *params,
        learner,
    )
    unaligned = rows[0]["unaligned"]
    marks = [dict(r) for r in rows if r["sort_key"] is not None]
    for mark in marks:
        del mark["unaligned"]
    return {**paginate(marks, params), "unalignedAnswers": unaligned}


@router.get("/classes/{classId}/progress")
async def class_progress(a: Teacher, params: Filters) -> ProgressPage[Progress]:
    """Class performance per primary standard and release. Check unalignedAnswers even when data is empty."""
    return await summarize(a, params, None, False)


@router.get("/classes/{classId}/learners/progress")
async def learner_progress(
    a: Teacher, params: Filters, learnerId: UUID | None = None
) -> ProgressPage[LearnerProgress]:
    """Per learner and standard. First attempts count one try per learner, assignment and item family."""
    return await summarize(a, params, learnerId, True)


@router.get("/classes/{classId}/attempts")
async def attempts(a: Teacher, params: Filters, learnerId: UUID | None = None) -> Page[Attempt]:
    """Inspect actual responses and scores, most recent first, in the current class only."""
    if learnerId:
        await history_member(a, params[1], learnerId)
    rows = await a.db.fetch(
        EVIDENCE
        + """, ordered AS (
        SELECT id,withdrawn,item_id AS "itemId",assignment_id AS "assignmentId",submission_id AS "submissionId",
        attempt_number AS "attemptNumber",effective_score=1 AS correct,submitted_at AS "submittedAt",
        learner_id AS "learnerId",raw_answer AS answer,
        (SELECT working FROM assessment_item_response w WHERE w.id=evidence.id) AS working,
        standard_id AS "standardId",
        code AS "standardCode",release,family_id AS "familyId",
        to_char(submitted_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS')||'/'||id::text AS sort_key
        FROM evidence
    ) SELECT * FROM ordered WHERE ($7::text IS NULL OR sort_key<$7) ORDER BY sort_key DESC LIMIT $8""",
        *params,
        learnerId,
    )
    return paginate(rows, params)
