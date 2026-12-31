import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  sum,
  lengthOf,
} from "./core.ts";

export async function filters(
  classId: string,
  a: Actor,
  assignmentId: string | null = null,
  standardId: any = null,
  start: any = null,
  until: any = null,
  cursor: any,
  limit: number = 50,
): Promise<any> {
  if (present(start && until && start >= until)) {
    fail(422, "The end must follow the start");
  }
  if (
    present(
      assignmentId &&
        !present(
          await a.db.fetchval(
            `SELECT id FROM assessment_form
       WHERE school_id=$1 AND class_id=$2 AND id=$3`,
            a.school,
            classId,
            assignmentId,
          ),
        ),
    )
  ) {
    missing();
  }
  return [
    a.school,
    classId,
    assignmentId,
    standardId,
    start,
    until,
    cursor,
    limit + 1,
  ];
}
const evidence = (
  table: "reviewed_answer" | "assignment_mark",
) => `WITH ranked AS (
    SELECT r.*,i.family_id,q.standard_id,d.code,q.release,NOT (p.active AND m.active) AS withdrawn,
    row_number() OVER(PARTITION BY r.assignment_id,r.learner_id,i.family_id
                      ORDER BY r.submitted_at,r.id) AS family_try
    FROM ${table} r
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
) `;
function paginate(rows: any, params: any): any {
  let results: any, size: any;
  size = params[7] - 1;
  results = rows.slice(0, size).map((r: any) => ({ ...r }));
  for (const r of results) {
    delete r.sort_key;
  }
  return {
    data: results,
    nextCursor: present(lengthOf(rows) > size)
      ? rows[size - 1]["sort_key"]
      : null,
  };
}
async function historyMember(a: Actor, classId: string, learner: string) {
  if (
    !(await a.db.fetchval(
      "SELECT 1 FROM organization_person_role WHERE school_id=$1 AND class_id=$2 AND person_id=$3 AND role='student'",
      a.school,
      classId,
      learner,
    ))
  )
    missing();
}
async function summarize(
  a: Actor,
  params: any,
  learner: any,
  individual: any,
): Promise<any> {
  let detail: any, group: any, rows: any, suffix: any;
  if (present(learner)) {
    await historyMember(a, params[1], learner);
  }
  detail = present(individual)
    ? 'learner_id AS "learnerId",bool_or(withdrawn) AS withdrawn,'
    : "";
  group = present(individual) ? ",learner_id" : "";
  suffix = present(individual) ? "||'/'||learner_id::text" : "";
  rows = await a.db.fetch(
    evidence("assignment_mark") +
      `, rollup AS (
        SELECT ${detail} standard_id AS "standardId",code AS "standardCode",release,
        count(DISTINCT learner_id) AS "learnerCount",count(DISTINCT family_id) AS "distinctFamilies",
        count(*) FILTER(WHERE family_try=1) AS "firstAttempts",
        count(*) FILTER(WHERE family_try=1 AND effective_score=1) AS "firstCorrect",
        count(*) AS attempts,sum(effective_score) AS correct,
        sum(points) FILTER (WHERE attempt_number=1) AS "pointsEarned",
        sum(max_points) FILTER (WHERE attempt_number=1) AS "pointsPossible",max(submitted_at) AS "lastAttemptAt",
        release||'/'||standard_id::text${suffix} AS sort_key
        FROM evidence WHERE effective_score IS NOT NULL AND release<>'variant-labels-v1' GROUP BY standard_id,code,release${group}
    ), limited AS (
        SELECT * FROM rollup WHERE ($7::text IS NULL OR sort_key>$7) ORDER BY sort_key LIMIT $8
    ) SELECT limited.*,total.unaligned FROM (
        SELECT count(*) AS unaligned FROM evidence WHERE id IS NOT NULL AND release='variant-labels-v1'
    ) total LEFT JOIN limited ON true ORDER BY sort_key`,
    ...params,
    learner,
  );
  const unalignedAnswers = rows[0].unaligned;
  const marks = rows.filter((r) => r.sort_key !== null);
  for (const mark of marks) delete mark.unaligned;
  return { ...paginate(marks, params), unalignedAnswers };
}
export async function class_progress(a: Actor, params: any): Promise<any> {
  return await summarize(a, params, null, false);
}
export async function learner_progress(
  a: Actor,
  params: any,
  learnerId: string,
): Promise<any> {
  return await summarize(a, params, learnerId, true);
}
export async function attempts(
  a: Actor,
  params: any,
  learnerId: string,
): Promise<any> {
  let rows: any;
  if (present(learnerId)) {
    await historyMember(a, params[1], learnerId);
  }
  rows = await a.db.fetch(
    evidence("reviewed_answer") +
      `, ordered AS (
        SELECT id,withdrawn,item_id AS "itemId",assignment_id AS "assignmentId",submission_id AS "submissionId",
        attempt_number AS "attemptNumber",effective_score=1 AS correct, points,max_points AS "maxPoints",submitted_at AS "submittedAt",
        learner_id AS "learnerId",raw_answer AS answer,
        (SELECT working FROM assessment_item_response w WHERE w.id=evidence.id) AS working,
        standard_id AS "standardId",
        code AS "standardCode",release,family_id AS "familyId",
        to_char(submitted_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS')||'/'||id::text AS sort_key
        FROM evidence
    ) SELECT * FROM ordered WHERE ($7::text IS NULL OR sort_key<$7) ORDER BY sort_key DESC LIMIT $8`,
    ...params,
    learnerId,
  );
  return paginate(rows, params);
}
