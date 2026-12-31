import { check, one, role, uuid, valid, audit } from "./db.mjs";

// Demo adapter for the same PostgreSQL policy and grid used by the school service.
export function policy(body) {
  const {
    mode = "practice",
    opensAt = null,
    closesAt = null,
    timeLimitMinutes = null,
    maxAttempts = null,
    scoreRelease = null,
    blockPaste = true,
    shuffleItems = false,
  } = body;
  const limit = (n, max) => n == null || (Number.isInteger(n) && n > 0 && n <= max);
  const date = (v) =>
    v == null ||
    (typeof v === "string" && /T.*(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v)));
  valid(
    ["practice", "assessment"].includes(mode) &&
      [null, "immediate", "complete", "manual"].includes(scoreRelease),
  );
  valid(
    typeof blockPaste === "boolean" &&
      typeof shuffleItems === "boolean" &&
      limit(timeLimitMinutes, 1440) &&
      limit(maxAttempts, 100),
  );
  valid(
    date(opensAt) &&
      date(closesAt) &&
      (!opensAt || !closesAt || Date.parse(opensAt) < Date.parse(closesAt)),
    "Check the opening and closing dates.",
  );
  const assessment = mode === "assessment";
  valid(!assessment || (scoreRelease !== "immediate" && [null, 1].includes(maxAttempts)));
  if (
    !assessment &&
    !opensAt &&
    !closesAt &&
    !timeLimitMinutes &&
    !maxAttempts &&
    !scoreRelease &&
    blockPaste &&
    !shuffleItems
  )
    return null;
  return [
    mode,
    opensAt,
    closesAt,
    timeLimitMinutes,
    assessment ? 1 : maxAttempts,
    scoreRelease || (assessment ? "complete" : "immediate"),
    blockPaste,
    shuffleItems,
  ];
}
export async function windowFor(db, a, section, id, start = false) {
  role(a, "student");
  valid(uuid(id));
  check(
    (await one(db, "SELECT lock_practice_source($1,$2,$3,$4) AS ok", [a.school, section, id, a.id])).ok,
  );
  if (start)
    await db.query(
      "UPDATE assessment_registration SET opened_at=clock_timestamp() WHERE assignment_id=$1 AND learner_id=$2 AND opened_at IS NULL",
      [id, a.id],
    );
  return one(
    db,
    "SELECT d.*,delivery_blocked(d) AS blocked FROM learner_delivery d WHERE assignment_id=$1 AND learner_id=$2",
    [id, a.id],
  );
}
export async function studentControl(db, a, section, id, child, method, body, item) {
  const state = await windowFor(db, a, section, id, child === "start");
  check(!state.blocked, 409, state.blocked);
  if (child === "start" && method === "POST")
    return { startedAt: state.opened_at, deadline: state.deadline };
  if (child === "signals" && method === "POST") {
    valid(["hidden", "returned", "paste_blocked", "fullscreen_exit"].includes(body.kind));
    await db.query(
      "INSERT INTO session_signal(assignment_id,learner_id,kind) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [id, a.id, body.kind],
    );
    return { accepted: true };
  }
  check(child === "drafts" && method === "PUT");
  valid(
    uuid(item) &&
      Number.isInteger(body.version) &&
      body.version >= 0 &&
      body.answer != null &&
      JSON.stringify(body.answer).length <= 4096,
  );
  check(
    await one(
      db,
      `SELECT 1 FROM assessment_form_section_item WHERE assignment_id=$1 AND item_id=$2
      AND NOT EXISTS(SELECT 1 FROM assessment_item_response WHERE assignment_id=$1 AND item_id=$2 AND learner_id=$3)`,
      [id, item, a.id],
    ),
  );
  const saved = await one(
    db,
    `INSERT INTO response_draft(assignment_id,learner_id,item_id,answer)
    SELECT $1,$2,$3,$4 WHERE $5::int=0 OR EXISTS(SELECT FROM response_draft WHERE assignment_id=$1 AND learner_id=$2 AND item_id=$3)
    ON CONFLICT(assignment_id,learner_id,item_id) DO UPDATE SET answer=excluded.answer,version=response_draft.version+1
    WHERE response_draft.version=$5 RETURNING item_id AS "itemId",answer,version`,
    [id, a.id, item, JSON.stringify(body.answer), body.version],
  );
  check(saved, 409, "This answer changed on another device. Reopen the assignment.");
  return saved;
}
export async function classroom(db, a, section, id, child, method) {
  role(a, "teacher");
  valid(uuid(id));
  const args = [a.school, section, id];
  if (child === "grid" && method === "GET") {
    const { grid } = await one(db, "SELECT class_grid($1,$2,$3) AS grid", args);
    check(grid);
    return grid;
  }
  check(child === "release-scores" && method === "POST");
  check(
    await one(
      db,
      `UPDATE assessment_form SET scores_released=true,version=version+CASE WHEN scores_released THEN 0 ELSE 1 END
    WHERE school_id=$1 AND class_id=$2 AND id=$3 AND status='active' RETURNING id`,
      args,
    ),
  );
  await audit(db, a, section, "release_scores", id);
  return { scoresReleased: true };
}
