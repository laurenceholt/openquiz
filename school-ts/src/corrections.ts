import { type Context, digest, fail, missing, teaching } from "./core.ts";
import { classParam, endpoint } from "./onboarding.ts";
import { score, validateKey } from "./math/index.ts";

const root =
  "/api/v1/classes/{classId}/assignments/{assignmentId}/items/{itemId}/corrections";
const params = ["classId", "assignmentId", "itemId"].map((name) => ({
  ...classParam,
  name,
}));
const change = {
  action: { type: "string", enum: ["key", "credit", "omit"] },
  rubric: {
    description:
      "For key, supply the corrected answer in the item's answer format. Otherwise send null.",
    anyOf: [
      { type: "string", minLength: 1, maxLength: 180 },
      {
        type: "array",
        items: { type: "string", maxLength: 256 },
        maxItems: 100,
      },
      {
        type: "object",
        additionalProperties: { type: "string", maxLength: 180 },
        maxProperties: 100,
      },
      { type: "null" },
    ],
  },
};
const preview = { type: "string", pattern: "^[0-9a-f]{64}$" };
const summary = {
  type: "object",
  properties: {
    changedMarks: { type: "integer" },
    protectedMarks: { type: "integer" },
    preview,
  },
};
export const correctionPaths = {
  [root + "/preview"]: {
    post: endpoint(
      "preview_correction",
      "Count first marks affected by a correction to this assignment only",
      change,
      200,
      true,
      params,
      summary,
    ),
  },
  [root]: {
    post: endpoint(
      "correct_question",
      "Apply a previewed correction, retaining manual marks. Preview again on conflict.",
      { ...change, preview },
      200,
      true,
      params,
      summary,
    ),
  },
};

export async function correctQuestion({ a, db, cmd, p, op }: Context) {
  await teaching(a);
  const { classId, assignmentId, itemId } = p;
  a.resource = assignmentId;
  const apply = op === "correct_question";
  // The student submission path holds a share lock on the assignment. Acquire
  // the exclusive lock before reading responses so none slip between keys.
  const task = await db.fetchval(
    `SELECT id FROM assessment_form WHERE school_id=$1 AND class_id=$2
 AND id=$3 AND status='active' ` + (apply ? "FOR UPDATE" : "FOR SHARE"),
    a.school,
    classId,
    assignmentId,
  );
  if (!task) missing();
  const q = await db.fetchrow(
    `SELECT i.item_type AS "itemType",i.stem,i.config,g.action,g.correction_id
 FROM assigned_question g JOIN assessment_item i ON i.id=g.item_id
 WHERE g.assignment_id=$1 AND g.item_id=$2`,
    assignmentId,
    itemId,
  );
  if (!q) missing();
  const { action, rubric } = cmd;
  const item = { ...q, rubric };
  if (q.itemType === "WrittenResponse" && a.agent)
    fail(403, "Only a teacher can change written marks.");
  if (q.itemType === "WrittenResponse" && action === "key")
    fail(422, "Use teacher marking for written responses.");
  if (action === "key") {
    try {
      validateKey(item);
    } catch {
      fail(422, "Choose a valid answer for this question.");
    }
  } else if (rubric !== null) fail(422);

  const rows = await db.fetch(
    `SELECT r.learner_id,r.removed,r.run_number,b.id,b.raw_answer,b.attempt_number,
 v.id AS review_id,coalesce(v.override_value,v.points)::float8 AS override_value,m.points AS effective_score
 FROM assessment_registration r
 LEFT JOIN assessment_item_response b ON b.assignment_id=r.assignment_id
    AND b.learner_id=r.learner_id AND b.run_number=r.run_number AND b.item_id=$2
 LEFT JOIN LATERAL (SELECT id,override_value,points FROM response_review
    WHERE response_id=b.id ORDER BY id DESC LIMIT 1) v ON true
 LEFT JOIN reviewed_answer m ON m.id=b.id
 WHERE r.assignment_id=$1 ORDER BY r.learner_id,b.attempt_number`,
    assignmentId,
    itemId,
  );
  const scores: { id: string; mark: number }[] = [];
  let changedMarks = 0,
    protectedMarks = 0;
  for (const r of rows) {
    let mark: number | null = null;
    if (action === "credit") mark = q.config.maxPoints ?? 1;
    if (action === "key" && r.id) {
      mark = Number(score(item, r.raw_answer));
      scores.push({ id: r.id, mark });
    }
    if (r.removed || r.attempt_number > 1) continue;
    if (r.override_value != null) protectedMarks++;
    const before =
      r.effective_score ??
      (q.action === "credit" ? (q.config.maxPoints ?? 1) : null);
    const after = action === "omit" ? null : (r.override_value ?? mark);
    if (before !== after) changedMarks++;
  }
  const token = digest(
    JSON.stringify([
      a.credential,
      task,
      itemId,
      q.correction_id,
      action,
      rubric,
      rows.map((r) => [
        r.learner_id,
        r.removed,
        r.run_number,
        r.id,
        r.review_id,
      ]),
    ]),
  ).toString("hex");
  const result = { changedMarks, protectedMarks, preview: token };
  if (!apply) return result;
  if (cmd.preview !== token)
    fail(
      409,
      "The question or its marks changed. Preview the correction again.",
    );
  const id = await db.fetchval(
    `INSERT INTO question_correction(assignment_id,item_id,action,rubric,author)
 VALUES($1,$2,$3,$4,$5) RETURNING id`,
    assignmentId,
    itemId,
    action,
    rubric === null ? null : JSON.stringify(rubric),
    a.credential,
  );
  if (scores.length)
    await db.execute(
      `INSERT INTO corrected_score(correction_id,response_id,score)
 SELECT $1,id,mark FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,mark smallint)`,
      id,
      JSON.stringify(scores),
    );
  // Each OneRoster grade needs a stable participant result ID, even for
  // someone awarded credit before their first answer. Do not start any timer.
  if (action === "credit")
    await db.execute(
      `INSERT INTO assessment_participant_session(assignment_id,learner_id)
 SELECT assignment_id,learner_id FROM assessment_registration WHERE assignment_id=$1 ON CONFLICT DO NOTHING`,
      assignmentId,
    );
  return result;
}
