import { type Context, fail, missing, page } from "./core.ts";

// Only the server can record an API action. Browser observations have a
// separate namespace, and cannot assert a result, identity or agent name.
export const interactions = [
  "page_view",
  "dialog_open",
  "dialog_close",
  "details_open",
  "details_close",
  "open_assignment",
  "exit_assignment",
  "start_timer",
  "question_view",
  "answer_selected",
  "answer_deselected",
  "answer_edited",
  "answer_started",
  "answer_sent",
  "answer_submit",
  "answer_invalid",
  "retry",
  "continue",
  "results_view",
  "resume",
  "math_key",
  "diagram_enlarge",
  "diagram_fit",
  "tab_hidden",
  "tab_returned",
  "paste_blocked",
  "page_leave",
  "link",
  "button",
  "form_submit",
  "field_change",
  "sign_out",
  "feedback_view",
  "celebration",
  "agent_access",
  "class_switch",
  "assignment_settings",
  "refresh",
  "new_assignment",
  "open_student",
  "manage_teachers",
] as const;
const uuid = { type: "string", format: "uuid" };
export const inputPath = {
  "/api/v1/me/events": {
    post: {
      operationId: "record_interactions",
      summary: "Record signed-in browser interactions",
      security: [{ HTTPBearer: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["events"],
              additionalProperties: false,
              properties: {
                classId: uuid,
                assignmentId: uuid,
                itemId: uuid,
                events: {
                  type: "array",
                  minItems: 1,
                  maxItems: 40,
                  items: {
                    type: "object",
                    required: ["id", "at", "action"],
                    additionalProperties: false,
                    properties: {
                      id: uuid,
                      at: {
                        type: "string",
                        format: "date-time",
                        maxLength: 40,
                      },
                      action: { type: "string", enum: interactions },
                    },
                  },
                },
              },
            },
          },
        },
      },
      responses: {
        204: { description: "Observations recorded or already received" },
      },
    },
  },
};
const timeline = (agent: boolean) => ({
  get: {
    operationId: agent ? "agent_events" : "user_events",
    summary: agent
      ? "Delegated actions in this school"
      : "User activity in this school",
    description:
      "Newest first. Use nextCursor as before to fetch an older page. Timestamps use UTC.",
    security: [{ HTTPBearer: [] }],
    parameters: Object.entries({
      before: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      personId: uuid,
      classId: uuid,
      assignmentId: uuid,
    }).map(([name, schema]) => ({
      name,
      in: "query" as const,
      required: false,
      schema,
    })),
    responses: {
      200: {
        description: "Activity page",
        content: { "application/json": { schema: { type: "object" } } },
      },
    },
  },
});
export const eventPaths = {
  "/api/v1/admin/events/users": timeline(false),
  "/api/v1/admin/events/agents": timeline(true),
};
export async function record(c: Context) {
  const { a, db, cmd } = c;
  if (a.agent !== null) fail(403);
  const { classId, assignmentId, itemId, events } = cmd;
  if ((itemId && !assignmentId) || (assignmentId && !classId)) fail(422);
  if (classId) await a.check_class(classId);
  if (a.bound_assignment && assignmentId && a.bound_assignment !== assignmentId)
    missing();
  if (
    assignmentId &&
    !(await db.fetchval(
      `SELECT f.id FROM assessment_form f WHERE f.school_id=$1 AND f.class_id=$2 AND f.id=$3
       AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM live_registration r
         WHERE r.assignment_id=f.id AND r.learner_id=$4))
       AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM assessment_form_section_item i
         WHERE i.assignment_id=f.id AND i.item_id=$5))`,
      a.school,
      classId,
      assignmentId,
      a.role === "student" ? a.person : null,
      itemId ?? null,
    ))
  )
    missing();
  await db.execute(
    `INSERT INTO audit_event(request_id,school_id,credential_id,class_id,assignment_id,item_id,
      resource_id,action,outcome,event_id,client_at)
     SELECT $1,$2,$3,$4,$5,$6,coalesce($6::uuid,$5::uuid),'ui.' || x.action,204,x.id,x.at
     FROM jsonb_to_recordset($7::jsonb) AS x(id uuid,at timestamptz,action text)
     ON CONFLICT (credential_id,event_id) WHERE event_id IS NOT NULL DO NOTHING`,
    c.id,
    a.school,
    a.credential,
    classId ?? null,
    assignmentId ?? null,
    itemId ?? null,
    JSON.stringify(events),
  );
}
export async function readEvents(c: Context) {
  c.a.require("admin");
  const { before, limit, personId, classId, assignmentId } = c.p;
  const rows = await c.db.fetch(
    `SELECT e.id,e.occurred_at AS "occurredAt",e.client_at AS "clientAt",
       e.request_id AS "requestId",c.person_id AS "personId",coalesce(c.delegated_role,p.role) AS role,
       c.agent_name AS "agentName",e.action,e.outcome,e.signal_kind AS "signalKind",
       e.class_id AS "classId",e.assignment_id AS "assignmentId",e.item_id AS "itemId",
       CASE WHEN e.action NOT IN ('approve_agent','disconnect') THEN e.resource_id END AS "resourceId",
       CASE WHEN e.event_id IS NULL THEN 'server' ELSE 'browser' END AS source
     FROM audit_event e JOIN credential c ON c.id=e.credential_id AND c.school_id=e.school_id
     JOIN person p ON p.id=c.person_id AND p.school_id=e.school_id
     WHERE e.school_id=$1 AND (c.agent_name IS NOT NULL)=$2
       AND ($3::bigint IS NULL OR e.id<$3) AND ($4::uuid IS NULL OR c.person_id=$4)
       AND ($5::uuid IS NULL OR e.class_id=$5)
       AND ($6::uuid IS NULL OR e.assignment_id=$6 OR
         (e.assignment_id IS NULL AND e.resource_id=$6 AND e.action IN ('practice','session_signal','respond','save_draft','assign','edit_assignment')))
     ORDER BY e.id DESC LIMIT $7`,
    c.a.school,
    c.op === "agent_events",
    before,
    personId,
    classId,
    assignmentId,
    limit + 1,
  );
  return page(rows, limit);
}
