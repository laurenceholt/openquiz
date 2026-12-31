import { type Context, fail, missing, teaching } from "./core.ts";
import { classParam, endpoint } from "./onboarding.ts";

const defaultsPath =
  "/api/v1/classes/{classId}/learners/{learnerId}/accommodations";
export const deliveryPath =
  "/api/v1/classes/{classId}/assignments/{assignmentId}/learners/{learnerId}";
const learnerParam = { ...classParam, name: "learnerId" };
const params = [classParam, learnerParam];
const target = [
  classParam,
  { ...classParam, name: "assignmentId" },
  learnerParam,
];
const receipt = {
  type: "object",
  properties: { assigned: { type: "boolean" } },
};
const fields = {
  extraMinutes: { type: "integer", minimum: 0, maximum: 1440 },
  // One minute is the shortest quiz. More than 144000% would always exceed
  // the existing registration limit of 1440 additional minutes.
  extraPercent: { type: "integer", minimum: 0, maximum: 144000 },
  allowPaste: { type: "boolean" },
};
const settings = {
  type: "object",
  properties: fields,
  required: Object.keys(fields),
};
export const accommodationPaths = {
  [defaultsPath]: {
    get: endpoint(
      "get_accommodations",
      "Read this student's school-wide settings for new assignments",
      null,
      200,
      true,
      params,
      settings,
    ),
    put: endpoint(
      "set_accommodations",
      "Set defaults for future assignments. Use minutes or percent, setting the other to zero. Extra time rounds up to whole minutes.",
      fields,
      200,
      true,
      params,
      settings,
    ),
  },
  [deliveryPath + "/restarts"]: {
    get: endpoint(
      "restart_history",
      "Read this student's prior quiz runs, including saved responses and marks",
      null,
      200,
      true,
      target,
      {
        type: "object",
        properties: { data: { type: "array", items: { type: "object" } } },
      },
    ),
    post: endpoint(
      "restart_quiz",
      "Restart the quiz for one student, preserving prior work in history. Supply the current runNumber from the grid.",
      { runNumber: { type: "integer", minimum: 1 } },
      200,
      true,
      target,
      { type: "object", properties: { runNumber: { type: "integer" } } },
    ),
  },
  [deliveryPath]: {
    put: endpoint(
      "add_recipient",
      "Add or restore this student on an active assignment",
      null,
      200,
      true,
      target,
      receipt,
    ),
    delete: endpoint(
      "remove_recipient",
      "Remove this student from the assignment and keep their work",
      null,
      200,
      true,
      target,
      receipt,
    ),
    get: endpoint(
      "get_delivery",
      "Read personal dates, time and paste exceptions for this assignment. Omitted dates inherit the class setting.",
      null,
      200,
      true,
      target,
      {
        type: "object",
        properties: {
          extraMinutes: fields.extraMinutes,
          allowPaste: fields.allowPaste,
          paused: { type: "boolean" },
          dueAt: { type: "string", format: "date-time" },
          closesAt: { type: "string", format: "date-time" },
        },
      },
    ),
  },
};
const columns = 'extra_minutes AS "extraMinutes",allow_paste AS "allowPaste"';
export async function accommodations({ a, db, p, cmd, op }: Context) {
  await teaching(a);
  await a.require_student(p.classId, p.learnerId);
  if (op === "add_recipient" || op === "remove_recipient") {
    a.resource = p.learnerId;
    const form = await db.fetchrow(
      `SELECT follow_up_learner FROM assessment_form WHERE school_id=$1 AND class_id=$2 AND id=$3 AND status='active' FOR UPDATE`,
      a.school,
      p.classId,
      p.assignmentId,
    );
    if (!form) missing();
    if (form.follow_up_learner && form.follow_up_learner !== p.learnerId)
      fail(409, "A follow-up belongs to its original student.");
    const assigned = op === "add_recipient";
    if (assigned) {
      await db.execute(
        "SELECT add_recipient($1,$2,true)",
        p.assignmentId,
        p.learnerId,
      );
    } else {
      await db.execute(
        "UPDATE assessment_registration SET removed=true WHERE assignment_id=$1 AND learner_id=$2 AND NOT removed",
        p.assignmentId,
        p.learnerId,
      );
    }
    return { assigned };
  }
  if (op === "get_delivery") {
    a.resource = p.assignmentId;
    const row = await db.fetchrow(
      `SELECT ${columns},paused,due_at AS "dueAt",closes_at AS "closesAt" FROM live_registration
      WHERE school_id=$1 AND class_id=$2 AND assignment_id=$3 AND learner_id=$4`,
      a.school,
      p.classId,
      p.assignmentId,
      p.learnerId,
    );
    if (!row) missing();
    if (row.closesAt == null) delete row.closesAt;
    if (row.dueAt == null) delete row.dueAt;
    return row;
  }
  a.resource = p.learnerId;
  if (op === "set_accommodations") {
    if (cmd.extraPercent && cmd.extraMinutes)
      fail(422, "Use extra minutes or a percentage, not both.");
    await db.execute(
      `INSERT INTO student_accommodation(school_id,learner_id,extra_minutes,extra_percent,allow_paste)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT(school_id,learner_id) DO UPDATE SET
       extra_minutes=excluded.extra_minutes,extra_percent=excluded.extra_percent,allow_paste=excluded.allow_paste`,
      a.school,
      p.learnerId,
      cmd.extraMinutes,
      cmd.extraPercent,
      cmd.allowPaste,
    );
  }
  return (
    (await db.fetchrow(
      `SELECT ${columns},extra_percent AS "extraPercent" FROM student_accommodation
   WHERE school_id=$1 AND learner_id=$2`,
      a.school,
      p.learnerId,
    )) ?? { extraMinutes: 0, extraPercent: 0, allowPaste: false }
  );
}

export async function restarts({ a, db, p, op, cmd }: Context) {
  await teaching(a);
  await a.require_student(p.classId, p.learnerId);
  a.resource = p.learnerId;
  const target = [p.assignmentId, p.learnerId];
  if (op === "restart_history") {
    if (
      !(await db.fetchval(
        "SELECT 1 FROM assessment_registration WHERE assignment_id=$1 AND learner_id=$2 AND school_id=$3 AND class_id=$4",
        ...target,
        a.school,
        p.classId,
      ))
    )
      missing();
    const data = await db.fetch(
      `SELECT h.run_number AS "runNumber",h.started_at AS "startedAt",
      h.restarted_at AS "restartedAt",h.teacher_id AS "teacherId",h.responses,h.drafts
      FROM assignment_restart h JOIN assessment_registration r USING(assignment_id,learner_id)
      WHERE h.assignment_id=$1 AND h.learner_id=$2 AND r.school_id=$3 AND r.class_id=$4
      ORDER BY h.run_number DESC`,
      ...target,
      a.school,
      p.classId,
    );
    return { data };
  }
  // Use the same locks as a normal submission, including a fresh read
  // after waiting for any in-flight answer or manual grade.
  if (
    !(await db.fetchval(
      "SELECT lock_practice_source($1,$2,$3,$4)",
      a.school,
      p.classId,
      ...target,
    ))
  )
    missing();
  const saved = await db.fetchval(
    `INSERT INTO assignment_restart(assignment_id,learner_id,run_number,teacher_id,started_at,responses,drafts)
     SELECT r.assignment_id,r.learner_id,r.run_number,$4,r.opened_at,
       coalesce((SELECT jsonb_agg(jsonb_build_object(
         'itemId',b.item_id,'attemptNumber',b.attempt_number,'responseId',b.id,
         'submittedAt',b.submitted_at,'answer',b.raw_answer,'originalCorrect',b.score_value=1,
         'points',m.points,'maxPoints',m.max_points,'feedback',m.feedback)
         || jsonb_strip_nulls(jsonb_build_object('working',w.working))
         ORDER BY b.submitted_at,b.id) FROM current_response b LEFT JOIN reviewed_answer m ON m.id=b.id
         JOIN assessment_item_response w ON w.id=b.id
         WHERE b.assignment_id=$1 AND b.learner_id=$2),'[]'),
       coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',item_id,'answer',answer,'version',version)
         || jsonb_strip_nulls(jsonb_build_object('working',working)))
         FROM response_draft WHERE assignment_id=$1 AND learner_id=$2),'[]')
       FROM live_registration r WHERE r.assignment_id=$1 AND r.learner_id=$2 AND r.run_number=$3
     RETURNING run_number`,
    ...target,
    cmd.runNumber,
    a.person,
  );
  if (!saved) fail(409, "The quiz was already restarted. Refresh the results.");
  await db.execute(
    "DELETE FROM response_draft WHERE assignment_id=$1 AND learner_id=$2",
    ...target,
  );
  await db.execute(
    `UPDATE assessment_registration r SET opened_at=NULL,handed_in_at=NULL,run_number=run_number+1,
       awaiting_release=f.scores_released AND f.score_release='manual'
       FROM assessment_form f WHERE f.id=r.assignment_id AND r.assignment_id=$1 AND r.learner_id=$2`,
    ...target,
  );
  return { runNumber: saved + 1 };
}
