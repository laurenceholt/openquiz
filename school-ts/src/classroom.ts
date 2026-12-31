import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  sum,
} from "./core.ts";
import { detail } from "./assignments.ts";
const ROOT = "/classes/{classId}/assignments/{assignmentId}";
export async function response_grid(
  classId: string,
  assignmentId: string,
  a: Actor,
): Promise<any> {
  let data: any;
  a.resource = assignmentId;
  data = await a.db.fetchval(
    "SELECT class_grid($1,$2,$3)",
    a.school,
    classId,
    assignmentId,
  );
  if (!present(data)) {
    missing();
  }
  data.unalignedAnswers = await a.db.fetchval(
    `SELECT count(*) FROM reviewed_answer JOIN assessment_form_section_item USING(assignment_id,item_id)
    WHERE assignment_id=$1 AND release='variant-labels-v1'`,
    assignmentId,
  );
  if (!a.idsOnly)
    data.solutions = await a.db.fetchval(
      "SELECT coalesce(jsonb_object_agg(item_id,solution),'{}') FROM assignment_solution WHERE assignment_id=$1",
      assignmentId,
    );
  if (!a.idsOnly) {
    const comments = await a.db.fetch(
      `SELECT learner_id,jsonb_object_agg(target,body) AS notes FROM teacher_comment
       JOIN live_registration USING(assignment_id, learner_id, run_number)
       WHERE assignment_id=$1 GROUP BY learner_id`,
      assignmentId,
    );
    const byStudent = new Map(comments.map((c) => [c.learner_id, c.notes]));
    for (const row of data.rows)
      if (byStudent.has(row.learnerId))
        row.comments = byStudent.get(row.learnerId);
  }
  return data;
}
export async function adjust_delivery(
  classId: string,
  assignmentId: string,
  learnerId: string,
  cmd: any,
  a: Actor,
): Promise<any> {
  let row: any;
  // ID-only agents may still pause/resume without receiving private fields.
  if (a.idsOnly && (cmd.extraMinutes != null || cmd.allowPaste != null))
    fail(403);
  await a.require_student(classId, learnerId);
  a.resource = assignmentId;
  if (cmd.closesAt != null) {
    const form = await a.db.fetchrow(
      "SELECT opens_at FROM assessment_form WHERE school_id=$1 AND class_id=$2 AND id=$3 FOR SHARE",
      a.school,
      classId,
      assignmentId,
    );
    if (!form) missing();
    if (form.opens_at && form.opens_at >= new Date(cmd.closesAt))
      fail(422, "Closing must follow opening.");
  }
  row = await a.db.fetchrow(
    `UPDATE assessment_registration SET extra_minutes=coalesce($5,extra_minutes),
    allow_paste=coalesce($6,allow_paste),paused=coalesce($7,paused),
    due_at=CASE WHEN $8 THEN $9 ELSE due_at END,
    closes_at=CASE WHEN $10 THEN $11 ELSE closes_at END
    WHERE school_id=$1 AND class_id=$2 AND assignment_id=$3 AND learner_id=$4 AND NOT removed
    RETURNING extra_minutes AS "extraMinutes",allow_paste AS "allowPaste",paused`,
    a.school,
    classId,
    assignmentId,
    learnerId,
    cmd.extraMinutes,
    cmd.allowPaste,
    cmd.paused,
    Object.hasOwn(cmd, "dueAt"),
    cmd.dueAt,
    Object.hasOwn(cmd, "closesAt"),
    cmd.closesAt,
  );
  if (!present(row)) {
    missing();
  }
  return { ...row };
}
export async function release_scores(
  classId: string,
  assignmentId: string,
  a: Actor,
): Promise<any> {
  a.resource = assignmentId;
  if (
    present(
      !present(
        await a.db.fetchval(
          `UPDATE assessment_form SET scores_released=true,
       version=version+CASE WHEN scores_released THEN 0 ELSE 1 END
       WHERE school_id=$1 AND class_id=$2 AND id=$3 AND status='active' RETURNING id`,
          a.school,
          classId,
          assignmentId,
        ),
      ),
    )
  ) {
    missing();
  }
  // The form update serializes release with submissions and reviews. A later
  // submission remains private until its own mark has been released.
  if (
    await a.db.fetchval(
      `SELECT 1 FROM reviewed_answer a JOIN organization_person_role m
    ON m.class_id=$2 AND m.person_id=a.learner_id AND m.active JOIN person p ON p.id=m.person_id AND p.active
    WHERE assignment_id=$1 AND written AND points IS NULL LIMIT 1`,
      assignmentId,
      classId,
    )
  )
    fail(409, "Mark the submitted writing before releasing scores.");
  await a.db.execute(
    `UPDATE response_review SET released_at=clock_timestamp()
   WHERE id IN (SELECT review_id FROM reviewed_answer WHERE assignment_id=$1 AND written AND waiting AND points IS NOT NULL)`,
    assignmentId,
  );
  await a.db.execute(
    "UPDATE assessment_registration SET awaiting_release=false WHERE assignment_id=$1 AND NOT removed AND awaiting_release",
    assignmentId,
  );
  return { scoresReleased: true };
}
export async function review_response(
  classId: string,
  assignmentId: string,
  responseId: string,
  cmd: any,
  a: Actor,
): Promise<any> {
  let feedback: any, row: any;
  if (present(a.agent && cmd.feedback != null)) {
    fail(403, "Only a signed-in teacher can select student feedback.");
  }
  a.resource = responseId;
  row = await a.db.fetchrow(
    `SELECT r.learner_id,g.written,g.max_points FROM current_response r JOIN graded_question g USING (assignment_id,item_id) JOIN assessment_form f
        ON f.id=r.assignment_id WHERE f.school_id=$1 AND f.class_id=$2 AND f.id=$3 AND r.id=$4 AND r.attempt_number=1
        FOR SHARE OF f FOR UPDATE OF r`,
    a.school,
    classId,
    assignmentId,
    responseId,
  );
  if (!present(row)) {
    missing();
  }
  await a.require_student(classId, row.learner_id);
  if (row.written) {
    if (a.agent) fail(403, "A signed-in teacher must mark written work.");
    if (
      cmd.override != null ||
      cmd.points == null ||
      cmd.points > row.max_points
    )
      fail(422, "Enter points within the rubric range.");
  } else if (cmd.points != null)
    fail(422, "Use a score override for this question.");
  feedback = cmd.feedback;
  if (present(a.agent)) {
    feedback = await a.db.fetchval(
      "SELECT feedback FROM reviewed_answer WHERE id=$1",
      responseId,
    );
  }
  await a.db.execute(
    "INSERT INTO response_review(response_id,author,feedback,override_value,points) VALUES($1,$2,$3,$4,$5)",
    responseId,
    a.credential,
    feedback,
    cmd.override,
    cmd.points,
  );
  return {
    responseId: String(responseId),
    ...(row.written && { points: cmd.points }),
    feedback: feedback,
    correct: await a.db.fetchval(
      "SELECT effective_score=1 FROM reviewed_answer WHERE id=$1",
      responseId,
    ),
  };
}
export async function component_evidence(
  classId: string,
  a: Actor,
  learnerId: string,
  componentId: any,
  assignmentId: string,
): Promise<any> {
  let rows: any;
  if (present(learnerId)) {
    await a.require_student(classId, learnerId);
  }
  if (present(assignmentId)) {
    await detail(a, classId, assignmentId);
  }
  rows = await a.db.fetch(
    `WITH observed AS (
      SELECT DISTINCT ON (x.release,x.component_id,r.assignment_id,r.learner_id,i.family_id)
       x.release,x.component_id,r.learner_id,i.family_id,r.submitted_at,r.effective_score
       FROM reviewed_answer r JOIN assessment_item i ON i.id=r.item_id
       JOIN assessment_form f ON f.id=r.assignment_id
       JOIN item_learning_component x ON x.item_id=r.item_id
       JOIN person p ON p.id=r.learner_id AND p.active
       JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=f.class_id AND m.active
       WHERE f.school_id=$1 AND f.class_id=$2 AND ($3::uuid IS NULL OR r.learner_id=$3)
       AND ($4::uuid IS NULL OR x.component_id=$4) AND ($5::uuid IS NULL OR f.id=$5) AND r.attempt_number=1 AND r.effective_score IS NOT NULL
       ORDER BY x.release,x.component_id,r.assignment_id,r.learner_id,i.family_id,r.submitted_at,r.id)
      SELECT o.release,o.component_id AS "componentId",c.description,count(*) AS "firstAttempts",
         count(DISTINCT family_id) AS "distinctFamilies",count(DISTINCT learner_id) AS "learnerCount",
         sum(effective_score) AS "firstCorrect", max(submitted_at) AS "lastAttemptAt"
      FROM observed o JOIN learning_component c ON c.release=o.release AND c.id=o.component_id
      GROUP BY o.release,o.component_id,c.description ORDER BY o.release,o.component_id`,
    a.school,
    classId,
    learnerId,
    componentId,
    assignmentId,
  );
  return { data: rows.map((r: any) => ({ ...r })), nextCursor: null };
}
