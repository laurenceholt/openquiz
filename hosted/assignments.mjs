import { isDeepStrictEqual } from "node:util";
import { policy, windowFor } from "./delivery.mjs";
import { pin, unpack, seedCatalog } from "./catalog.mjs";
import { score } from "../demo/room.mjs";
import { audit, check, digest, member, one, page, role, rows, uuid, valid } from "./db.mjs";

const taskFields = `f.id,f.class_id AS "classId",f.title,f.status,f.version,f.due_at AS "dueAt",f.created_at AS "createdAt",f.mode,f.opens_at AS "opensAt",f.closes_at AS "closesAt",f.score_release AS "scoreRelease",f.time_limit_minutes AS "timeLimitMinutes", f.max_attempts AS "maxAttempts",f.shuffle_items AS "shuffleItems", f.block_paste AS "blockPaste"`;
const assignment = `SELECT ${taskFields}, f.follow_up_for AS "followUpFor", f.scores_released AS "scoresReleased", c.person_id AS "teacherId", c.agent_name AS "agentName",
  ARRAY(SELECT r.learner_id FROM assessment_registration r JOIN organization_person_role m ON m.class_id=r.class_id
    AND m.person_id=r.learner_id AND m.active JOIN person p ON p.id=m.person_id AND p.active
    WHERE r.assignment_id=f.id ORDER BY r.learner_id) AS "learnerIds",
  ARRAY(SELECT q.item_id FROM assessment_form_section_item q WHERE q.assignment_id=f.id ORDER BY sequence_number) AS "itemIds"
  FROM assessment_form f JOIN credential c ON c.id=f.credential_id WHERE f.school_id=$1 AND f.class_id=$2`;

export async function followUp(db, a, section, id, learner, lock = false) {
  role(a, "teacher");
  valid(uuid(id) && uuid(learner));
  await member(db, a, section, learner);
  const args = [a.school, section, id, learner];
  if (lock) check((await one(db, "SELECT lock_practice_source($1,$2,$3,$4) AS ok", args)).ok);
  await seedCatalog(db);
  const { plan } = await one(db, "SELECT practice_plan($1,$2,$3,$4,true) AS plan", args);
  check(plan);
  if (!lock) await audit(db, a, section, "follow_up", id);
  return { ...plan, items: plan.items.map(unpack) };
}

export async function assignments(db, a, section, id, method, body, key, learner) {
  role(a, "teacher");
  const base = [a.school, section];
  if (id) valid(uuid(id));
  if (method === "GET" && !id) {
    if (learner) await member(db, a, section, learner);
    return page(
      await rows(
        db,
        assignment +
          ` AND ($3::uuid IS NULL OR EXISTS(
      SELECT 1 FROM assessment_registration r WHERE r.assignment_id=f.id AND r.learner_id=$3))
      ORDER BY f.created_at DESC`,
        [...base, learner],
      ),
    );
  }
  const detail = async (key) => {
    const result = await one(db, assignment + " AND f.id=$3", [...base, key]);
    check(result);
    return result;
  };
  if (method === "GET" && id) return detail(id);
  if (method === "PATCH" && id) {
    valid(["active", "cancelled"].includes(body.status) && Number.isInteger(body.version));
    check(
      await one(
        db,
        `UPDATE assessment_form SET status=$4,version=version+1
      WHERE school_id=$1 AND class_id=$2 AND id=$3 AND version=$5 RETURNING id`,
        [...base, id, body.status, body.version],
      ),
      409,
      "This assignment changed. Refresh to see its latest status.",
    );
    await audit(db, a, section, "edit_assignment", id);
    return detail(id);
  }
  check(method === "POST" && !id, 405);
  const { learnerIds, itemIds, dueAt } = body;
  const ids = (v, max) =>
    Array.isArray(v) && v.length > 0 && v.length <= max && v.every(uuid) && new Set(v).size === v.length;
  valid(
    typeof body.title === "string" && body.title.trim() && body.title.length <= 180,
    "Enter an assignment name.",
  );
  const title = body.title.trim();
  valid(key && /^[\w.:-]{1,128}$/.test(key) && ids(itemIds, 100));
  valid(body.wholeClass === true ? learnerIds == null : !body.wholeClass && ids(learnerIds, 200));
  valid(dueAt == null || (typeof dueAt === "string" && Number.isFinite(Date.parse(dueAt))));
  const payload = [section, title, learnerIds || null, itemIds, dueAt || null];
  if (body.followUpFor != null) {
    valid(uuid(body.followUpFor) && learnerIds?.length === 1);
    payload.push(body.followUpFor);
  }
  const settings = policy(body);
  if (settings) payload.push(settings);
  const hash = digest(JSON.stringify(payload));
  const task = await one(
    db,
    `INSERT INTO assessment_form (school_id,class_id,title,due_at,credential_id,request_key,request_hash)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(credential_id,request_key) DO NOTHING RETURNING id`,
    [...base, title, dueAt, a.credential, key, hash],
  );
  if (!task) {
    const previous = await one(
      db,
      "SELECT id,request_hash FROM assessment_form WHERE credential_id=$1 AND request_key=$2",
      [a.credential, key],
    );
    check(
      previous?.request_hash.equals(hash),
      409,
      "This request was already used for a different assignment.",
    );
    return detail(previous.id);
  }
  if (settings)
    await db.query(
      `UPDATE assessment_form SET mode=$2,opens_at=$3,closes_at=$4,time_limit_minutes=$5,max_attempts=$6,score_release=$7,block_paste=$8,shuffle_items=$9 WHERE id=$1`,
      [task.id, ...settings],
    );
  const learners = await db.query(
    `INSERT INTO assessment_registration(school_id,class_id,assignment_id,learner_id)
    SELECT $1,$2,$3,m.person_id FROM organization_person_role m JOIN person p ON m.person_id=p.id
    WHERE m.school_id=$1 AND m.class_id=$2 AND m.active AND p.active AND m.role='student'
    AND ($4::uuid[] IS NULL OR m.person_id=ANY($4)) FOR SHARE OF m,p`,
    [...base, task.id, learnerIds],
  );
  check(learners.rowCount > 0 && (!learnerIds || learners.rowCount === learnerIds.length));
  if (body.followUpFor) {
    const plan = await followUp(db, a, section, body.followUpFor, learnerIds[0], true);
    const allowed = new Set(plan.items.map((q) => q.id));
    check(
      plan.status === "ready" && itemIds.every((id) => allowed.has(id)),
      409,
      "Follow-up changed. Refresh the preview before assigning.",
    );
    await db.query("UPDATE assessment_form SET follow_up_for=$2,follow_up_learner=$3 WHERE id=$1", [
      task.id,
      body.followUpFor,
      learnerIds[0],
    ]);
  }
  const pinned = await pin(db, a.school, itemIds);
  const selected = await db.query(
    `INSERT INTO assessment_form_section_item(school_id,class_id,assignment_id,item_id,sequence_number,release,standard_id)
    SELECT $1,$2,$3,i.id,array_position($4::uuid[],i.id),k.release,k.standard_id FROM assessment_item i
    JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
    WHERE i.school_id=$1 AND i.id=ANY($4) AND i.published AND (i.catalog_id IS NULL OR EXISTS(SELECT FROM catalog_item c WHERE c.id=i.catalog_id AND c.published)) AND k.review_status IN ('approved','demo') FOR SHARE OF i,k`,
    [...base, task.id, pinned],
  );
  check(selected.rowCount === itemIds.length);
  await audit(db, a, section, "assign", task.id, 201);
  return detail(task.id);
}

const mine = `SELECT ${taskFields},
  (SELECT count(*)::int FROM assessment_form_section_item q WHERE q.assignment_id=f.id) AS "itemCount",
  (SELECT count(*)::int FROM assessment_item_response t WHERE t.assignment_id=f.id AND t.learner_id=$3 AND t.attempt_number=1) AS "answeredCount",
  CASE WHEN d.can_score THEN (SELECT count(*)::int FROM reviewed_answer t WHERE t.assignment_id=f.id AND t.learner_id=$3 AND t.attempt_number=1 AND t.effective_score=1) END AS "correctCount",
  d.opened_at AS "startedAt",d.deadline,d.extra_minutes AS "extraMinutes",clock_timestamp() AS "serverNow",d.paused
  FROM assessment_form f JOIN assessment_registration r ON r.assignment_id=f.id JOIN learner_delivery d ON d.assignment_id=f.id AND d.learner_id=r.learner_id
  WHERE f.school_id=$1 AND f.class_id=$2 AND r.learner_id=$3 AND f.status='active'`;

export async function practice(db, a, section, id) {
  role(a, "student");
  const params = [a.school, section, a.id];
  if (!id) return page(await rows(db, mine + " ORDER BY f.created_at DESC", params));
  valid(uuid(id));
  const state = await windowFor(db, a, section, id);
  const task = await one(db, mine + " AND f.id=$4 FOR SHARE OF f FOR SHARE OF r", [...params, id]);
  check(task, 404, "This assignment is no longer available.");
  check(!state.blocked || (task.answeredCount === task.itemCount && !state.paused), 409, state.blocked);
  task.blockPaste = state.block_paste;
  task.drafts = await rows(
    db,
    'SELECT item_id AS "itemId",answer,version FROM response_draft WHERE assignment_id=$1 AND learner_id=$2',
    [id, a.id],
  );
  task.items = await rows(
    db,
    `SELECT i.id,i.stem,i.item_type AS "itemType",i.config,c.presentation FROM assessment_form_section_item q
    JOIN assessment_item i ON i.id=q.item_id LEFT JOIN catalog_item c ON c.id=i.catalog_id WHERE q.assignment_id=$1 ORDER BY CASE WHEN $2::boolean THEN md5(q.item_id::text||$3::text||$1::uuid::text) END,q.sequence_number`,
    [id, state.shuffle_items, a.id],
  );
  task.items = task.items.map(unpack);
  task.responses = await rows(
    db,
    `SELECT item_id AS "itemId",raw_answer AS answer,score_value=1 AS correct,submitted_at AS "submittedAt"
    FROM assessment_item_response WHERE assignment_id=$1 AND learner_id=$2 AND attempt_number=1 ORDER BY submitted_at`,
    [id, a.id],
  );
  task.answeredCount = task.responses.length;
  if (!state.can_score) for (const row of task.responses) row.correct = null;
  return task;
}

const scored = `id, assignment_id AS "assignmentId",item_id AS "itemId",submission_id AS "submissionId",
  score_value=1 AS correct,attempt_number AS "attemptNumber",submitted_at AS "submittedAt"`;
export async function submit(db, a, section, id, { itemId, submissionId, answer }) {
  role(a, "student");
  valid(uuid(id) && uuid(itemId) && uuid(submissionId));
  const state = await windowFor(db, a, section, id);
  // Serialize writes for a learner and assignment, including two devices
  // answering at once. The first committed answer determines the score.
  const q = await one(
    db,
    `SELECT i.item_type AS "itemType", i.config, i.rubric
    FROM assessment_registration r JOIN assessment_form f ON f.id=r.assignment_id
    JOIN assessment_form_section_item x ON x.assignment_id=f.id JOIN assessment_item i ON x.item_id=i.id
    WHERE f.school_id=$1 AND f.class_id=$2 AND r.learner_id=$3 AND f.status='active' AND f.id=$4 AND i.id=$5
    FOR SHARE OF f FOR UPDATE OF r`,
    [a.school, section, a.id, id, itemId],
  );
  check(q, 404, "This assignment is no longer available.");
  const prev = await one(
    db,
    `SELECT ${scored},raw_answer FROM assessment_item_response
    WHERE assignment_id=$1 AND learner_id=$2 AND submission_id=$3`,
    [id, a.id, submissionId],
  );
  if (prev) {
    check(
      prev.itemId === itemId && isDeepStrictEqual(prev.raw_answer, answer),
      409,
      "This submission was already used.",
    );
    delete prev.raw_answer;
    if (!state.can_score) prev.correct = null;
    return prev;
  }
  check(!state.blocked, 409, state.blocked);
  if (state.max_attempts)
    check(
      !(await one(
        db,
        "SELECT 1 FROM assessment_item_response WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3 AND attempt_number>=$4",
        [id, a.id, itemId, state.max_attempts],
      )),
      409,
      "No further attempts are available.",
    );
  let correct;
  try {
    correct = score(q, answer);
  } catch (error) {
    valid(false, error.message);
  }
  const started = await one(
    db,
    `INSERT INTO assessment_participant_session (assignment_id,learner_id)
    VALUES($1,$2) ON CONFLICT (assignment_id,learner_id) DO NOTHING RETURNING id`,
    [id, a.id],
  );
  const session =
    started ||
    (await one(
      db,
      `SELECT id FROM assessment_participant_session WHERE assignment_id=$1 AND learner_id=$2`,
      [id, a.id],
    ));
  const saved = await one(
    db,
    `INSERT INTO assessment_item_response
    (participant_session_id,assignment_id,learner_id,item_id,submission_id,raw_answer,score_value,attempt_number)
    VALUES($1,$2,$3,$4,$5,$6,$7,(SELECT COALESCE(max(attempt_number),0)+1 FROM assessment_item_response
      WHERE assignment_id=$2 AND learner_id=$3 AND item_id=$4)) RETURNING ${scored}`,
    [session.id, id, a.id, itemId, submissionId, JSON.stringify(answer), Number(correct)],
  );
  await audit(db, a, section, "respond", id, 201);
  if (!state.can_score) saved.correct = null;
  await db.query("DELETE FROM response_draft WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3", [
    id,
    a.id,
    itemId,
  ]);
  return saved;
}
