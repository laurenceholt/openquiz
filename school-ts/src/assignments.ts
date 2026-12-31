import { unpack } from "./presentation.ts";
import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  same,
  page,
  digest,
  enumerate,
  some,
  unique,
  contains,
  project,
  lengthOf,
} from "./core.ts";

import { pin } from "./external.ts";

export const TASK = `f.id, f.class_id AS "classId",f.title,f.status,f.version,
        f.created_at AS "createdAt", f.mode,
        f.opens_at AS "opensAt", f.max_attempts AS "maxAttempts",
        f.time_limit_minutes AS "timeLimitMinutes", f.score_release AS "scoreRelease", f.answer_release AS "answerRelease",
        f.shuffle_items AS "shuffleItems",f.read_aloud AS "readAloud" `;
const ASSIGNMENT =
  "SELECT " +
  TASK +
  `, f.block_paste AS "blockPaste", f.due_at AS "dueAt", f.closes_at AS "closesAt", f.auto_enroll AS "autoEnroll",f.whole_class AS "wholeClass", f.follow_up_for AS "followUpFor", f.quiz_revision_id AS "quizRevisionId", f.scores_released AND NOT EXISTS (SELECT FROM live_registration r WHERE r.assignment_id=f.id AND r.awaiting_release) AND NOT EXISTS (
    SELECT FROM reviewed_answer w WHERE w.assignment_id=f.id AND w.waiting) AS "scoresReleased", c.person_id AS "teacherId", c.agent_name AS "agentName",
    ARRAY(SELECT q.item_id FROM assessment_form_section_item q
          WHERE q.assignment_id=f.id AND q.allow_working ORDER BY sequence_number) AS "workingItemIds",
    ARRAY(SELECT r.learner_id FROM live_registration r
        JOIN organization_person_role m ON m.class_id=r.class_id AND m.person_id=r.learner_id AND m.active
        JOIN person p ON p.id=m.person_id AND p.active
        WHERE r.assignment_id=f.id ORDER BY r.learner_id) AS "learnerIds",
    (SELECT jsonb_object_agg(item_id,max_points) FROM graded_question WHERE assignment_id=f.id AND written) AS "writingPoints",
    ARRAY(SELECT d.learner_id FROM assignment_run d
          JOIN organization_person_role m ON m.class_id=d.class_id AND m.person_id=d.learner_id AND m.active
          JOIN person p ON p.id=d.learner_id AND p.active
          WHERE d.assignment_id=f.id AND d.ended_at IS NOT NULL ORDER BY d.learner_id) AS "endedLearnerIds",
    ARRAY(SELECT q.item_id FROM assigned_question q WHERE q.assignment_id=f.id AND action='credit') AS "creditedItemIds",
    ARRAY(SELECT q.item_id FROM assigned_question q WHERE q.assignment_id=f.id AND action='omit' ORDER BY sequence_number) AS "omittedItemIds",
    ARRAY(SELECT q.item_id FROM graded_question q WHERE q.assignment_id=f.id
          ORDER BY sequence_number) AS "itemIds"
    FROM assessment_form f JOIN credential c ON c.id=f.credential_id
    WHERE f.school_id=$1 AND f.class_id=$2`;
export async function assignments(
  classId: string,
  a: Actor,
  learnerId: string,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  if (present(learnerId)) {
    await a.require_student(classId, learnerId);
  }
  rows = await a.db.fetch(
    ASSIGNMENT +
      ` AND ($3::uuid IS NULL OR EXISTS
        (SELECT 1 FROM live_registration WHERE assignment_id=f.id AND learner_id=$3))
        AND ($4::uuid IS NULL OR f.id>$4) ORDER BY f.id LIMIT $5`,
    a.school,
    classId,
    learnerId,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
export async function detail(
  a: Actor,
  class_id: any,
  assignment_id: any,
): Promise<any> {
  let row: any;
  a.resource = assignment_id;
  row = await a.db.fetchrow(
    ASSIGNMENT + " AND f.id=$3",
    a.school,
    class_id,
    assignment_id,
  );
  if (!present(row)) {
    missing();
  }
  return row;
}
export async function get_assignment(
  classId: string,
  assignmentId: string,
  a: Actor,
): Promise<any> {
  return await detail(a, classId, assignmentId);
}
async function plan(
  a: Actor,
  section: any,
  source: any,
  learner: any,
  lock: any = false,
): Promise<any> {
  let args: any, result: any;
  args = [a.school, section, source, learner];
  if (
    present(
      lock &&
        !present(
          await a.db.fetchval(
            "SELECT lock_practice_source($1,$2,$3,$4)",
            ...args,
          ),
        ),
    )
  ) {
    missing();
  }
  result = await a.db.fetchval(
    "SELECT practice_plan($1,$2,$3,$4,false)",
    ...args,
  );
  if (!present(result)) {
    missing();
  }
  return result;
}
export async function follow_up(
  classId: string,
  assignmentId: string,
  learnerId: string,
  a: Actor,
): Promise<any> {
  let result: any;
  a.resource = assignmentId;
  await a.require_student(classId, learnerId);
  result = await plan(a, classId, assignmentId, learnerId);
  result.items = result.items.map((i: any) => unpack(i));
  return result;
}
export async function assign(
  classId: string,
  cmd: any,
  a: Actor,
  response: Context,
  key: string,
): Promise<any> {
  let choices: any,
    fingerprint: any,
    form: any,
    found: any,
    ids: any,
    items: any,
    learner: any,
    learners: any,
    payload: any,
    preview: any,
    prior: any;
  payload = JSON.stringify(
    project(
      cmd,
      [
        ...(cmd.workingItemIds == null ? ["workingItemIds"] : []),
        ...(cmd.answerRelease == null ? ["answerRelease"] : []),
        ...(cmd.followUpFor == null ? ["followUpFor"] : []),
        ...(!cmd.autoEnroll ? ["autoEnroll"] : []),
        ...(cmd.readAloud ? ["readAloud"] : []),
      ],
      null,
    ),
  );
  if (
    present(
      cmd.quizRevisionId == null &&
        cmd.workingItemIds == null &&
        same(cmd.mode, "practice") &&
        cmd.blockPaste &&
        cmd.readAloud &&
        !cmd.autoEnroll &&
        !present(cmd.shuffleItems) &&
        !present(
          some([
            cmd.opensAt,
            cmd.closesAt,
            cmd.maxAttempts,
            cmd.timeLimitMinutes,
            cmd.scoreRelease,
            cmd.answerRelease,
          ]),
        ),
    )
  ) {
    payload = JSON.stringify(
      project(
        cmd,
        [],
        [
          ...["title", "learnerIds", "wholeClass", "itemIds", "dueAt"],
          ...(present(cmd.followUpFor) ? ["followUpFor"] : unique()),
        ],
      ),
    );
  }
  fingerprint = digest(
    Buffer.concat([
      Buffer.from(classId.replaceAll("-", ""), "hex"),
      Buffer.from(payload),
    ]),
  );
  form = await a.db.fetchval(
    `INSERT INTO assessment_form
        (school_id,class_id,title,due_at,credential_id,request_key,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (credential_id,request_key) DO NOTHING
        RETURNING id`,
    a.school,
    classId,
    cmd.title,
    cmd.dueAt,
    a.credential,
    key,
    fingerprint,
  );
  if (!present(form)) {
    prior = await a.db.fetchrow(
      `SELECT id,request_hash FROM assessment_form
            WHERE credential_id=$1 AND request_key=$2`,
      a.credential,
      key,
    );
    if (present(!same(prior.request_hash, fingerprint))) {
      fail(409, "This idempotency key was used for a different request");
    }
    response.status = 200;
    return await detail(a, classId, prior.id);
  }
  ids = cmd.itemIds;
  if (!cmd.quizRevisionId && !cmd.followUpFor) ids = await pin(a, ids);
  if (present(cmd.quizRevisionId)) {
    ids = await a.db.fetchval(
      "SELECT item_ids FROM quiz_revision WHERE school_id=$1 AND id=$2",
      a.school,
      cmd.quizRevisionId,
    );
    if (!present(ids)) {
      missing();
    }
  }
  await a.db.execute(
    `UPDATE assessment_form SET quiz_revision_id=$2, mode=$3, opens_at=$4,
         closes_at=$5,time_limit_minutes=$6,max_attempts=$7,score_release=$8,
         block_paste=$9,shuffle_items=$10,read_aloud=$11,auto_enroll=$12,whole_class=$13,answer_release=$14 WHERE id=$1`,
    form,
    cmd.quizRevisionId,
    cmd.mode,
    cmd.opensAt,
    cmd.closesAt,
    cmd.timeLimitMinutes,
    present(same(cmd.mode, "assessment")) ? 1 : cmd.maxAttempts,
    cmd.scoreRelease ||
      (present(same(cmd.mode, "assessment")) ? "complete" : "immediate"),
    cmd.blockPaste,
    cmd.shuffleItems,
    cmd.readAloud,
    cmd.autoEnroll,
    cmd.wholeClass,
    cmd.answerRelease ?? (cmd.mode === 'assessment' ? 'closed' : 'question'),
  );
  if (cmd.autoEnroll)
    await a.db.execute(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 90473))",
      classId,
    );
  learners = await a.db.fetch(
    `SELECT m.person_id,d.extra_minutes,d.extra_percent,d.allow_paste FROM organization_person_role m
        JOIN person p ON m.person_id=p.id AND p.active
        LEFT JOIN student_accommodation d ON d.school_id=m.school_id AND d.learner_id=m.person_id
        WHERE m.school_id=$1 AND m.class_id=$2 AND m.role='student' AND m.active
        AND ($3::uuid[] IS NULL OR m.person_id=ANY($3)) FOR SHARE OF m,p`,
    a.school,
    classId,
    cmd.learnerIds,
  );
  if (
    present(
      cmd.learnerIds && !same(lengthOf(learners), lengthOf(cmd.learnerIds)),
    )
  ) {
    missing();
  }
  if (!present(learners)) {
    fail(409, "This class has no active learners");
  }
  if (present(cmd.followUpFor)) {
    learner = learners[0]["person_id"];
    preview = await plan(a, classId, cmd.followUpFor, learner, true);
    choices = unique(preview.items.map((i: any) => i.id));
    if (
      present(
        !same(preview.status, "ready") ||
          some(ids.map((i: any) => !contains(choices, String(i)))),
      )
    ) {
      fail(409, "Follow-up changed. Refresh the preview before assigning.");
    }
    await a.db.execute(
      "UPDATE assessment_form SET follow_up_for=$2,follow_up_learner=$3 WHERE id=$1",
      form,
      cmd.followUpFor,
      learner,
    );
  }
  items = await a.db.fetch(
    `SELECT i.id,i.item_type,k.release,k.standard_id,
        i.config @> '{"allowWorking":true}' AS wants_steps FROM assessment_item i
        JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
        WHERE i.school_id=$1 AND i.id=ANY($2::uuid[]) AND i.published
        AND (i.catalog_id IS NULL OR EXISTS(SELECT 1 FROM catalog_item c WHERE c.id=i.catalog_id AND c.published))
        AND k.review_status IN ('approved','demo') FOR SHARE OF i,k`,
    a.school,
    ids,
  );
  if (present(!same(lengthOf(items), lengthOf(ids)))) {
    missing();
  }
  if (items.some((i: any) => i.item_type === "WrittenResponse"))
    await a.db.execute(
      "UPDATE assessment_form SET score_release='manual' WHERE id=$1",
      form,
    );
  found = Object.fromEntries(items.map((r: any) => [r.id, r]));
  // External IDs are pinned to school copies in the same order as the request.
  const selected = new Set<string>();
  for (const id of cmd.workingItemIds ?? []) {
    const target = ids[(cmd.itemIds ?? ids).indexOf(id)];
    if (!target || found[target].item_type === "WrittenResponse")
      fail(422, "Choose assigned, automatically scored questions for working.");
    selected.add(target);
  }
  await a.db.executemany(
    `INSERT INTO assessment_form_section_item
        (school_id,class_id,assignment_id,item_id,sequence_number,release,standard_id,allow_working)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    enumerate(ids, 1).map(([n, i]: any) => [
      a.school,
      classId,
      form,
      i,
      n,
      found[i]["release"],
      found[i]["standard_id"],
      cmd.workingItemIds == null
        ? found[i].item_type !== "WrittenResponse" && found[i].wants_steps
        : selected.has(i),
    ]),
  );
  await a.db.executemany(
    `INSERT INTO assessment_registration
        (school_id,class_id,assignment_id,learner_id,extra_minutes,allow_paste)
        VALUES ($1,$2,$3,$4,$5,$6)`,
    learners.map((r: any) => {
      const minutes = !cmd.timeLimitMinutes
        ? 0
        : r.extra_minutes ||
          Math.ceil((cmd.timeLimitMinutes * (r.extra_percent ?? 0)) / 100);
      if (minutes > 1440)
        fail(
          422,
          "The time limit would require more than 1,440 extra minutes. Choose a shorter quiz.",
        );
      return [
        a.school,
        classId,
        form,
        r.person_id,
        minutes,
        r.allow_paste ?? false,
      ];
    }),
  );
  return await detail(a, classId, form);
}
export async function edit_assignment(
  classId: string,
  assignmentId: string,
  cmd: any,
  a: Actor,
): Promise<any> {
  let closes: any, dates: any, opens: any, updated: any;
  a.resource = assignmentId;
  dates = await a.db.fetchrow(
    "SELECT opens_at,closes_at,whole_class FROM assessment_form WHERE school_id=$1 AND class_id=$2 AND id=$3 AND version=$4 FOR UPDATE",
    a.school,
    classId,
    assignmentId,
    cmd.version,
  );
  if (!present(dates)) {
    await detail(a, classId, assignmentId);
    fail(409, "Assignment changed. Refresh before editing.");
  }
  if (cmd.autoEnroll && !dates.whole_class)
    fail(422, "Automatic enrollment requires a whole-class assignment.");
  opens = present(contains(Object.keys(cmd), "opensAt"))
    ? cmd.opensAt
    : dates.opens_at;
  closes = present(contains(Object.keys(cmd), "closesAt"))
    ? cmd.closesAt
    : dates.closes_at;
  if (
    present(
      opens &&
        closes &&
        new Date(opens).valueOf() >= new Date(closes).valueOf(),
    )
  ) {
    fail(422, "Opening must precede closing.");
  }
  updated = await a.db.fetchval(
    `UPDATE assessment_form SET opens_at=$9,closes_at=$10,title=COALESCE($5,title),
        auto_enroll=coalesce($11,auto_enroll),status=COALESCE($6,status),due_at=CASE WHEN $7 THEN $8 ELSE due_at END,version=version+1
        WHERE school_id=$1 AND class_id=$2 AND id=$3 AND version=$4 RETURNING id`,
    a.school,
    classId,
    assignmentId,
    cmd.version,
    cmd.title,
    cmd.status,
    contains(Object.keys(cmd), "dueAt"),
    cmd.dueAt,
    opens,
    closes,
    cmd.autoEnroll,
  );
  if (!present(updated)) {
    await detail(a, classId, assignmentId);
    fail(409, "Assignment changed. Refresh before editing.");
  }
  return await detail(a, classId, assignmentId);
}
