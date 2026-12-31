import { randomUUID } from "node:crypto";
import { type Context, fail, missing } from "./core.ts";
import { issue_card, reset_staff } from "./local_identity.ts";
import { classParam, endpoint } from "./onboarding.ts";

const staffPath = "/api/v1/admin/invitations";
export const staffLink = "/#staff-invitations";
export const staffRequestPaths = {
  [staffPath + "/request"]: {
    post: endpoint(
      "request_invitations",
      "Ask an administrator to print invitations for teachers without a login",
      {},
    ),
  },
};
const cardPath = "/api/v1/classes/{classId}/cards";
export const cardRequestPaths = {
  [cardPath + "/request"]: {
    post: endpoint(
      "request_cards",
      "Request private sign-in cards for this class",
      {},
      200,
      true,
      [classParam],
    ),
  },
};
export const printPaths = {
  ...cardRequestPaths,
  [cardPath]: {
    get: endpoint(
      "card_status",
      "Review a pending class print job",
      null,
      200,
      true,
      [classParam],
    ),
    post: endpoint(
      "print_cards",
      "Generate a set of student cards on a teacher screen",
      { mode: { enum: ["pin", "icons"] }, replace: { type: "boolean" } },
      200,
      true,
      [classParam],
    ),
  },
  "/api/v1/admin/card-expiry": {
    get: endpoint("card_expiry", "Read the expiry for new student cards", null),
    put: endpoint(
      "set_card_expiry",
      "Set school card expiry in UTC or null for one year",
      {
        date: { anyOf: [{ type: "string", format: "date" }, { type: "null" }] },
      },
    ),
  },
  ...staffRequestPaths,
  [staffPath]: {
    get: endpoint("staff_logins", "Review local login states", null),
    post: endpoint(
      "print_invitations",
      "Create single-use invitations on a personal admin screen",
      {
        personIds: {
          type: "array",
          minItems: 1,
          uniqueItems: true,
          items: { type: "string", format: "uuid" },
        },
        replace: { type: "boolean" },
      },
    ),
  },
};

async function staff(c: Context) {
  return c.db.fetch(
    `SELECT p.id,p.display_name AS "displayName",l.username,
 CASE WHEN l.secret_hash IS NOT NULL THEN 'active' WHEN l.activation_until>now() THEN 'invited'
 WHEN l.activation_until IS NOT NULL THEN 'expired' ELSE 'missing' END AS state
 FROM person p LEFT JOIN local_account l ON p.id=l.person_id
 WHERE p.school_id=$1 AND p.role='teacher' AND p.active ORDER BY p.id`,
    c.a.school,
  );
}
async function staff_logins(c: Context) {
  c.a.require("admin", true);
  const pending = await c.db.fetchval(
    "SELECT staff_invitations_requested FROM organization WHERE id=$1",
    c.a.school,
  );
  return { pending, data: await staff(c) };
}
async function request_invitations(c: Context) {
  c.a.require("admin");
  const count = (await staff(c)).filter(
    (p) => p.state === "missing" || p.state === "expired",
  ).length;
  if (count)
    await c.db.execute(
      "UPDATE organization SET staff_invitations_requested=true WHERE id=$1",
      c.a.school,
    );
  return { count, link: staffLink };
}
async function print_invitations(c: Context) {
  c.a.require("admin", true);
  const people = new Map((await staff(c)).map((p) => [p.id, p]));
  const data: Record<string, unknown>[] = [];
  for (const id of c.cmd.personIds) {
    const p = people.get(id);
    if (!p) missing();
    if ((p.state === "active" || p.state === "invited") && !c.cmd.replace)
      fail(
        409,
        "Confirm that you want to replace the current login or invitation first.",
      );
    const username = p.username ?? "teacher-" + randomUUID().slice(0, 8);
    data.push({
      id,
      displayName: p.displayName,
      ...(await reset_staff(c.a, id, { username })),
    });
  }
  if (
    !(await staff(c)).some(
      (p) => p.state === "missing" || p.state === "expired",
    )
  )
    await c.db.execute(
      "UPDATE organization SET staff_invitations_requested=false WHERE id=$1",
      c.a.school,
    );
  return { data };
}
async function card_expiry(c: Context) {
  c.a.require("admin", true);
  return {
    date: await c.db.fetchval(
      "SELECT card_expiry::text FROM organization WHERE id=$1",
      c.a.school,
    ),
  };
}
async function set_card_expiry(c: Context) {
  c.a.require("admin", true);
  const ok = await c.db.fetchval(
    "UPDATE organization SET card_expiry=$1 WHERE id=$2 AND ($1::date IS NULL OR $1::date>=current_date) RETURNING true",
    c.cmd.date,
    c.a.school,
  );
  if (!ok) fail(422, "Choose today or a later date.");
  return card_expiry(c);
}
async function roster(c: Context, lock = false) {
  return c.db.fetch(
    `SELECT p.id,p.display_name AS name,EXISTS(SELECT 1 FROM learner_card l WHERE l.person_id=p.id AND valid_until>now()) AS existing
 FROM organization_person_role m JOIN person p ON m.person_id=p.id WHERE m.school_id=$1 AND m.class_id=$2 AND m.role='student' AND m.active AND p.active ORDER BY p.id ${lock ? "FOR UPDATE OF p" : ""}`,
    c.a.school,
    c.p.classId,
  );
}
async function pending(c: Context, requested: boolean) {
  await c.db.execute(
    "UPDATE organization_person_role SET cards_requested=$1 WHERE class_id=$2 AND person_id=$3 AND active AND role='teacher'",
    requested,
    c.p.classId,
    c.a.person,
  );
}
async function request_cards(c: Context) {
  c.a.require("teacher");
  const count = (await roster(c)).length;
  await pending(c, count > 0);
  return { count, link: "/#cards=" + c.p.classId };
}
async function card_status(c: Context) {
  c.a.require("teacher", true);
  const rows = await roster(c);
  return {
    count: rows.length,
    existing: rows.filter((r) => r.existing).length,
    pending: await c.db.fetchval(
      "SELECT cards_requested FROM organization_person_role WHERE class_id=$1 AND person_id=$2",
      c.p.classId,
      c.a.person,
    ),
  };
}
async function print_cards(c: Context) {
  c.a.require("teacher", true);
  const members = await roster(c, true);
  if (!members.length) fail(409, "Enroll a student first.");
  if (!c.cmd.replace && (await roster(c)).some((p) => p.existing))
    fail(409, "Confirm replacement before printing new cards.");
  const data: Record<string, unknown>[] = [];
  for (const p of members)
    data.push({
      name: p.name,
      ...(await issue_card(c.a, c.p.classId, p.id, c.cmd)),
    });
  await pending(c, false);
  return {
    data: data.sort((a, b) => String(a.name).localeCompare(String(b.name))),
  };
}
export const printing = {
  card_expiry,
  set_card_expiry,
  request_cards,
  card_status,
  print_cards,
  staff_logins,
  request_invitations,
  print_invitations,
};
