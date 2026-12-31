import { type Context, fail, missing } from "./core.ts";
import { classParam, endpoint } from "./onboarding.ts";

export const commentPaths = {
  "/api/v1/classes/{classId}/assignments/{assignmentId}/learners/{learnerId}/comment":
    {
      put: endpoint(
        "write_comment",
        "Send a teacher comment with results. Use null for the whole quiz and empty text to clear.",
        {
          itemId: {
            anyOf: [{ type: "string", format: "uuid" }, { type: "null" }],
          },
          text: { type: "string", maxLength: 500, pattern: "^[^\\u0000]*$" },
          runNumber: { type: "integer", minimum: 1 },
        },
        200,
        true,
        ["classId", "assignmentId", "learnerId"].map((name) => ({
          ...classParam,
          name,
        })),
      ),
    },
};
export async function writeComment({ a, db, p, cmd }: Context) {
  a.require("teacher", true);
  const { assignmentId, learnerId, classId } = p;
  const run = await db.fetchval(
    "SELECT run_number FROM live_registration WHERE school_id=$1 AND class_id=$2 AND assignment_id=$3 AND learner_id=$4 FOR UPDATE",
    a.school,
    classId,
    assignmentId,
    learnerId,
  );
  if (!run) missing();
  if (run !== cmd.runNumber)
    fail(409, "This student has a new attempt. Refresh before commenting.");
  if (
    cmd.itemId &&
    !(await db.fetchval(
      "SELECT 1 FROM assignment_mark WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3 AND attempt_number=1",
      assignmentId,
      learnerId,
      cmd.itemId,
    ))
  )
    missing();
  a.resource = assignmentId;
  const target = cmd.itemId || "quiz";
  const text = cmd.text.trim();
  // The registration lock serializes edits and restarts. Never forward text to an agent.
  if (text)
    await db.execute(
      `INSERT INTO teacher_comment(assignment_id,learner_id,run_number,target,teacher_id,body)
   VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (assignment_id,learner_id,run_number,target)
   DO UPDATE SET teacher_id=excluded.teacher_id,body=excluded.body,updated_at=clock_timestamp()`,
      assignmentId,
      learnerId,
      run,
      target,
      a.person,
      text,
    );
  else
    await db.execute(
      "DELETE FROM teacher_comment WHERE assignment_id=$1 AND learner_id=$2 AND run_number=$3 AND target=$4",
      assignmentId,
      learnerId,
      run,
      target,
    );
  return { saved: !!text };
}
