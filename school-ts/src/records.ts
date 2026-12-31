import { type Context, digest, fail, missing, type DB } from "./core.ts";
import { endpoint } from "./onboarding.ts";

const root = "/api/v1/admin/records/";
const targetId = { type: "string", format: "uuid" };
const actions = ["export_student", "delete_student", "delete_class_work"];
export const recordRequestPaths = {
  [root + "prepare"]: {
    post: endpoint(
      "prepare_records",
      "Prepare a student export, student deletion or class work deletion for the administrator. Open link to review. Only a personal session can confirm.",
      { targetId, action: { type: "string", enum: actions } },
    ),
  },
};
const confirm = (action: string, summary: string, word = "DELETE") => ({
  post: endpoint(action, summary, {
    targetId,
    confirmation: targetId,
    confirm: { const: word },
  }),
});
export const recordPaths = {
  ...recordRequestPaths,
  [root + "export_student"]: confirm(
    "export_student",
    "Export one student's records privately",
    "EXPORT",
  ),
  [root + "delete_student"]: confirm(
    "delete_student",
    "Permanently remove one student and their work",
  ),
  [root + "delete_class_work"]: confirm(
    "delete_class_work",
    "Permanently remove class assignments and work, preserving the roster",
  ),
};

// School authorization and target checks precede all reads of related records.
// Lock the student or class and each assignment while confirming. Submissions,
// marks, new registrations and assignment creation share these same parents.
async function scope({ db, a, cmd }: Context, action: string) {
  const byClass = action === "delete_class_work",
    id = cmd.targetId;
  const subject = await db.fetchrow(
    byClass
      ? "SELECT title AS label FROM course_section WHERE school_id=$1 AND id=$2 FOR UPDATE"
      : "SELECT display_name AS label,external_id FROM person WHERE school_id=$1 AND id=$2 AND role='student' FOR UPDATE",
    a.school,
    id,
  );
  if (!subject) missing();
  const student = byClass ? null : id;
  const forms = await db.fetch(
    `SELECT f.id FROM assessment_form f WHERE f.school_id=$1 AND
   (f.class_id=$2 OR EXISTS(SELECT FROM assessment_registration r WHERE r.assignment_id=f.id AND r.learner_id=$3))
   ORDER BY f.id FOR UPDATE OF f`,
    a.school,
    byClass ? id : null,
    student,
  );
  const assignments = forms.map((f) => f.id);
  const registrations = await db.fetch(
    `SELECT assignment_id,learner_id FROM assessment_registration WHERE assignment_id=ANY($1::uuid[]) ORDER BY assignment_id,learner_id FOR UPDATE`,
    assignments,
  );
  const shared = new Set(
    registrations
      .filter((r) => student && r.learner_id !== student)
      .map((r) => r.assignment_id),
  );
  const remove = assignments.filter((id) => !shared.has(id));
  const affected = registrations.filter(
    (r) => !student || r.learner_id === student,
  );
  const responses = await db.fetch(
    "SELECT id FROM assessment_item_response WHERE assignment_id=ANY($1::uuid[]) AND ($2::uuid IS NULL OR learner_id=$2) ORDER BY id FOR UPDATE",
    assignments,
    student,
  );
  const summary = {
    assignments: assignments.length,
    removedAssignments: action === "export_student" ? 0 : remove.length,
    students: student ? 1 : new Set(affected.map((r) => r.learner_id)).size,
    responses: responses.length,
  };
  return {
    student,
    assignments,
    remove,
    subject,
    summary,
    hash: digest(
      JSON.stringify([subject, assignments, registrations, responses]),
    ),
  };
}

export async function records(c: Context) {
  const { db, cmd, a, op } = c,
    preparing = op === "prepare_records";
  a.require("admin", !preparing);
  const action = preparing ? cmd.action : op;
  const stale =
    "Review this request again. The selection changed or the confirmation expired.";
  const prior = preparing
    ? null
    : await db.fetchrow(
        `DELETE FROM record_confirmation WHERE credential_id=$1 AND target_id=$2 AND action=$3 AND nonce=$4 AND valid_until>clock_timestamp() RETURNING scope_hash`,
        a.credential,
        cmd.targetId,
        action,
        cmd.confirmation,
      );
  if (!preparing && !prior) fail(409, stale);
  const plan = await scope(c, action);
  if (preparing) {
    const safe = {
      action,
      targetId: cmd.targetId,
      link: "/#records=" + action + "/" + cmd.targetId,
      ...plan.summary,
    };
    if (a.agent) return safe;
    const confirmation = await db.fetchval(
      `INSERT INTO record_confirmation(credential_id,target_id,action,scope_hash)
   VALUES($1,$2,$3,$4) ON CONFLICT(credential_id) DO UPDATE SET target_id=excluded.target_id,action=excluded.action,scope_hash=excluded.scope_hash,nonce=excluded.nonce,valid_until=excluded.valid_until RETURNING nonce`,
      a.credential,
      cmd.targetId,
      action,
      plan.hash,
    );
    const days = process.env.OQ_BACKUP_RETENTION_DAYS;
    return {
      ...safe,
      ...plan.subject,
      confirmation,
      backupDays: days && /^\d{1,6}$/.test(days) ? Number(days) : null,
    };
  }
  if (!plan.hash.equals(prior.scope_hash)) fail(409, stale);
  if (action === "export_student")
    return exportStudent(db, cmd.targetId, plan.assignments);
  await purge(db, a.school, plan);
  return { deleted: true, ...plan.summary };
}

// Export records, including historical versions of marks. Never package bearer
// tokens, hashes, one-time login proofs, PINs, answer keys or classmates' data.
async function exportStudent(db: DB, id: string, assignments: string[]) {
  const rows = (query: string) => db.fetch(query, id);
  return {
    exportedAt: new Date().toISOString(),
    student: await db.fetchrow(
      "SELECT id,school_id,display_name,role,active,external_id,google_id FROM person WHERE id=$1",
      id,
    ),
    enrollment: await rows(
      "SELECT m.*,c.title,c.subject,c.external_id AS class_external_id FROM organization_person_role m JOIN course_section c ON c.id=m.class_id WHERE m.person_id=$1",
    ),
    accommodations: await rows(
      "SELECT * FROM student_accommodation WHERE learner_id=$1",
    ),
    cards: await rows(
      "SELECT class_id,mode,school_wide,valid_until,failures,locked_until FROM learner_card WHERE person_id=$1",
    ),
    accounts: await rows(
      "SELECT username,verified_email,activation_until,recovery_until,failures,locked_until FROM local_account WHERE person_id=$1",
    ),
    oidc: await rows(
      "SELECT issuer,subject FROM oidc_identity WHERE person_id=$1",
    ),
    lti: await rows(
      "SELECT encode(registration,'hex') AS registration,subject FROM lti_identity WHERE person_id=$1",
    ),
    launches: await rows(
      "SELECT assignment_id,subject,resource_id,expires_at FROM lti_handoff WHERE person_id=$1",
    ),
    credentials: await rows(
      "SELECT id,issued_at,expires_at,revoked_at,bound_class_id,bound_assignment_id,school_card FROM credential WHERE person_id=$1",
    ),
    assignments: await db
      .fetch(
        "SELECT to_jsonb(f)-ARRAY['credential_id','request_hash','request_key'] AS entry FROM assessment_form f WHERE id=ANY($1::uuid[])",
        assignments,
      )
      .then((rs) => rs.map((r) => r.entry)),
    registrations: await rows(
      "SELECT * FROM assessment_registration WHERE learner_id=$1",
    ),
    questions: await db.fetch(
      `SELECT q.assignment_id,q.item_id,q.sequence_number,q.release,q.standard_id,i.item_type,i.stem,i.config,i.passage_id,p.title AS passage_title,p.body AS passage_text
    FROM assessment_form_section_item q JOIN assessment_item i ON i.id=q.item_id LEFT JOIN reading_passage p ON p.id=i.passage_id WHERE q.assignment_id=ANY($1::uuid[]) ORDER BY q.assignment_id,q.sequence_number`,
      assignments,
    ),
    sessions: await rows(
      "SELECT * FROM assessment_participant_session WHERE learner_id=$1",
    ),
    restarts: await rows(
      "SELECT * FROM assignment_restart WHERE learner_id=$1 ORDER BY restarted_at",
    ),
    drafts: await rows("SELECT * FROM response_draft WHERE learner_id=$1"),
    responses: await rows(
      `SELECT r.*,v.points,v.max_points,v.effective_score,v.waiting,v.feedback FROM assessment_item_response r LEFT JOIN reviewed_answer v ON r.id=v.id WHERE r.learner_id=$1 ORDER BY r.submitted_at`,
    ),
    marks: await rows(
      "SELECT assignment_id,item_id,points,max_points,waiting,attempt_number FROM assignment_mark WHERE learner_id=$1",
    ),
    comments: await rows(
      "SELECT * FROM teacher_comment WHERE learner_id=$1 ORDER BY updated_at",
    ),
    reviews: await rows(
      "SELECT v.id,v.response_id,c.person_id AS teacher_id,v.feedback,v.override_value,v.points,v.created_at,v.released_at FROM response_review v JOIN credential c ON c.id=v.author JOIN assessment_item_response r ON r.id=v.response_id WHERE r.learner_id=$1",
    ),
    corrections:
      await rows(`SELECT q.assignment_id,q.item_id,q.action,q.changed_at,s.response_id,s.score FROM question_correction q JOIN assessment_registration r ON q.assignment_id=r.assignment_id
    LEFT JOIN (SELECT c.* FROM corrected_score c JOIN assessment_item_response a ON a.id=c.response_id WHERE a.learner_id=$1) s ON s.correction_id=q.id WHERE r.learner_id=$1`),
    signals: await rows("SELECT * FROM session_signal WHERE learner_id=$1"),
    events:
      await rows(`SELECT e.id,e.occurred_at,e.class_id,e.resource_id,e.action,e.outcome,e.event_id,e.client_at,e.assignment_id,e.item_id,e.signal_kind,e.request_id FROM audit_event e JOIN credential c ON e.credential_id=c.id
    WHERE e.school_id=(SELECT school_id FROM person WHERE id=$1) AND
      (c.person_id=$1 OR e.resource_id=$1 OR e.resource_id IN (SELECT id FROM assessment_item_response WHERE learner_id=$1)
      OR e.resource_id IN (SELECT id FROM assessment_participant_session WHERE learner_id=$1)
      OR e.resource_id IN (SELECT id FROM credential WHERE person_id=$1)) ORDER BY e.id`),
  };
}

async function purge(
  db: DB,
  school: string,
  { student, remove, assignments }: Awaited<ReturnType<typeof scope>>,
) {
  // Delete in foreign key order. A shared form survives a single pupil's
  // deletion. Class erasure removes only forms from the selected class.
  const where =
    "assignment_id=ANY($1::uuid[]) AND ($2::uuid IS NULL OR learner_id=$2)";
  const work = (sql: string) => db.execute(sql, assignments, student);
  const responseIds = "SELECT id FROM assessment_item_response WHERE " + where;
  const credentials =
    "SELECT id FROM credential WHERE school_id=$1 AND (person_id=$2 OR bound_assignment_id=ANY($3::uuid[]))";
  const bound = (sql: string) => db.execute(sql, school, student, remove);
  await bound(`DELETE FROM audit_event WHERE school_id=$1 AND
   (credential_id IN (${credentials}) OR resource_id IN (${credentials}) OR resource_id=$2 OR assignment_id=ANY($3::uuid[]) OR resource_id=ANY($3::uuid[])
     OR resource_id IN (SELECT id FROM assessment_item_response WHERE learner_id=$2 OR assignment_id=ANY($3::uuid[]))
     OR resource_id IN (SELECT id FROM assessment_participant_session WHERE learner_id=$2 OR assignment_id=ANY($3::uuid[])))`);
  for (const table of ["mcp_code", "content_write", "record_confirmation"])
    await bound(
      "DELETE FROM " + table + " WHERE credential_id IN (" + credentials + ")",
    );
  await bound("DELETE FROM credential WHERE id IN (" + credentials + ")");
  await db.execute(
    "DELETE FROM lti_handoff WHERE person_id=$1 OR assignment_id=ANY($2::uuid[])",
    student,
    remove,
  );
  await db.execute(
    "DELETE FROM lti_resource WHERE assignment_id=ANY($1::uuid[])",
    remove,
  );
  for (const table of ["response_review", "corrected_score"])
    await work(
      "DELETE FROM " + table + " WHERE response_id IN (" + responseIds + ")",
    );
  for (const table of [
    "response_draft",
    "session_signal",
    "assessment_item_response",
    "assessment_participant_session",
  ])
    await work("DELETE FROM " + table + " WHERE " + where);
  await db.execute(
    "UPDATE assessment_form SET follow_up_for=NULL,follow_up_learner=NULL WHERE id=ANY($1::uuid[]) OR follow_up_learner=$2",
    remove,
    student,
  );
  await work("DELETE FROM assessment_registration WHERE " + where);
  for (const table of ["question_correction", "assessment_form_section_item"])
    await db.execute(
      "DELETE FROM " + table + " WHERE assignment_id=ANY($1::uuid[])",
      remove,
    );
  await db.execute(
    "DELETE FROM assessment_form WHERE id=ANY($1::uuid[])",
    remove,
  );
  if (student) {
    for (const table of [
      "learner_card",
      "oidc_identity",
      "lti_identity",
      "local_account",
      "organization_person_role",
    ])
      await db.execute("DELETE FROM " + table + " WHERE person_id=$1", student);
    await db.execute(
      "DELETE FROM student_accommodation WHERE learner_id=$1",
      student,
    );
    await db.execute(
      "DELETE FROM record_confirmation WHERE target_id=$1",
      student,
    );
    await db.execute(
      "DELETE FROM person WHERE id=$1 AND school_id=$2 AND role='student'",
      student,
      school,
    );
  }
}
