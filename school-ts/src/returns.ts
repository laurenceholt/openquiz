import { type Context, teaching } from "./core.ts";

const uuid = { type: "string", format: "uuid" };
export const returnPath =
  "/api/v1/classes/{classId}/learners/{learnerId}/return-activity";
export const returnSpec = {
  operationId: "return_activity",
  summary: "Review this learner’s recent tab returns and subsequent answers",
  description:
    "Last 30 days. Descriptive only. The page can also hide for an app switch or screen lock. Never infer misconduct or change scores from these observations.",
  security: [{ HTTPBearer: [] }],
  parameters: ["classId", "learnerId"].map((name) => ({
    name,
    in: "path" as const,
    required: true,
    schema: uuid,
  })),
  responses: {
    200: {
      description:
        "Count of distinct questions with an accepted response and those with a return followed by an edit within 10 seconds and a submission within 60 seconds. Latest matching sequence per question.",
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              answeredCount: { type: "integer" },
              matchedCount: { type: "integer" },
              returnsObserved: { type: "integer" },
              data: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    assignmentId: uuid,
                    itemId: uuid,
                    submittedAt: { type: "string", format: "date-time" },
                    awayMs: { type: "integer" },
                    editMs: { type: "integer" },
                    submitMs: { type: "integer" },
                    editKind: { type: "string", enum: ["entry", "selection"] },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};
export const returnPaths = { [returnPath]: { get: returnSpec } };

type Observation = {
  sessionId: string;
  assignmentId: string;
  itemId: string;
  action: string;
  at: Date;
  submittedAt: Date | null;
};
type State = {
  itemId: string;
  hidden: number;
  returned?: number;
  edit?: number;
  kind?: "entry" | "selection";
};
export function summarize(rows: Observation[]) {
  // Rows arrive in browser order within each signed-in session. Use client
  // intervals only. Never subtract the student's clock from the server clock.
  const states = new Map<string, State>();
  const matches = new Map<
    string,
    {
      assignmentId: string;
      itemId: string;
      submittedAt: Date;
      awayMs: number;
      editMs: number;
      submitMs: number;
      editKind: "entry" | "selection";
    }
  >();
  let returnsObserved = 0;
  for (const row of rows) {
    const { sessionId, assignmentId, itemId, action, submittedAt } = row;
    const time = row.at.getTime();
    const key = sessionId + "/" + assignmentId;
    const seq = states.get(key);
    if (action === "ui.tab_hidden") {
      states.set(key, { itemId, hidden: time });
      continue;
    }
    if (!seq) continue;
    if (
      seq.itemId !== itemId ||
      action === "ui.question_view" ||
      action === "ui.page_leave"
    ) {
      states.delete(key);
      continue;
    }
    if (action === "ui.tab_returned") {
      if (seq.returned !== undefined || time <= seq.hidden) {
        states.delete(key);
        continue;
      }
      seq.returned = time;
      returnsObserved++;
      continue;
    }
    if (seq.returned === undefined || time - seq.returned > 60000) {
      states.delete(key);
      continue;
    }
    if (action === "ui.answer_started" || action === "ui.answer_selected") {
      if (seq.edit === undefined) {
        seq.edit = time;
        seq.kind = action === "ui.answer_started" ? "entry" : "selection";
      }
      continue;
    }
    if (action !== "ui.answer_sent") continue;
    states.delete(key);
    if (
      !submittedAt ||
      seq.edit === undefined ||
      !seq.kind ||
      seq.edit - seq.returned > 10000 ||
      time < seq.edit
    )
      continue;
    const question = assignmentId + "/" + itemId;
    const previous = matches.get(question);
    if (!previous || submittedAt > previous.submittedAt)
      matches.set(question, {
        assignmentId,
        itemId,
        submittedAt,
        awayMs: seq.returned - seq.hidden,
        editMs: seq.edit - seq.returned,
        submitMs: time - seq.returned,
        editKind: seq.kind,
      });
  }
  return {
    matchedCount: matches.size,
    returnsObserved,
    data: [...matches.values()].sort(
      (a, b) => b.submittedAt.getTime() - a.submittedAt.getTime(),
    ),
  };
}

export async function returnActivity(c: Context) {
  const { classId, learnerId } = c.p;
  await teaching(c.a);
  await c.a.require_student(classId, learnerId);
  const args = [c.a.school, classId, learnerId];
  const answeredCount = await c.db.fetchval(
    `SELECT count(DISTINCT (r.assignment_id,r.item_id))::integer FROM assessment_item_response r
     JOIN assessment_form f ON f.id=r.assignment_id
     WHERE f.school_id=$1 AND f.class_id=$2 AND r.learner_id=$3
       AND r.submitted_at >= now()-interval '30 days'`,
    ...args,
  );
  const observations = await c.db.fetch(
    `SELECT e.credential_id AS "sessionId",e.assignment_id AS "assignmentId",e.item_id AS "itemId",
        e.action,e.client_at AS at,r.submitted_at AS "submittedAt"
     FROM audit_event e
     JOIN credential k ON k.id=e.credential_id AND k.school_id=e.school_id
     LEFT JOIN assessment_item_response r ON e.action='ui.answer_sent' AND r.learner_id=k.person_id
       AND r.assignment_id=e.assignment_id AND r.item_id=e.item_id AND r.submission_id=e.event_id
       AND r.submitted_at >= now()-interval '30 days'
       AND r.submitted_at BETWEEN e.occurred_at-interval '2 minutes' AND e.occurred_at+interval '2 minutes'
     WHERE e.school_id=$1 AND e.class_id=$2 AND k.person_id=$3 AND k.agent_name IS NULL
       AND e.occurred_at >= now()-interval '30 days' AND e.client_at IS NOT NULL AND e.item_id IS NOT NULL
       AND e.action IN ('ui.question_view','ui.tab_hidden','ui.tab_returned','ui.page_leave',
                        'ui.answer_started','ui.answer_selected','ui.answer_sent')
     ORDER BY e.client_at,e.id`,
    ...args,
  );
  return { answeredCount, ...summarize(observations) };
}
