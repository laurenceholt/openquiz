import { createHash, randomBytes } from "node:crypto";

export const digest = (value) => createHash("sha256").update(value).digest();
export const secret = () => randomBytes(32).toString("base64url");
export const uuid = (v) => typeof v === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(v);
export class ClientError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(ok, status = 404, message = "This is unavailable in your current school or class.") {
  if (!ok) throw new ClientError(status, message);
}
export function valid(ok, message = "Please check your entry.") {
  check(ok, 422, message);
}
export function role(a, r, personal = false) {
  check(a.role === r && (!personal || !a.agent), 403, "This account cannot perform that action.");
}
export const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
export const rows = async (db, sql, params) => (await db.query(sql, params)).rows;
export function page(data) {
  return { data, nextCursor: null };
}

// Only server-authored table and column names are used here. Bind all fixture values.
export async function insertRows(db, table, entries) {
  if (!entries.length) return;
  const columns = Object.keys(entries[0]).join(",");
  await db.query(
    "INSERT INTO " +
      table +
      " (" +
      columns +
      ") SELECT " +
      columns +
      " FROM jsonb_populate_recordset(NULL::" +
      table +
      ",$1::jsonb)",
    [JSON.stringify(entries)],
  );
}

export async function member(db, a, section, studentId) {
  check(uuid(section) && (!studentId || uuid(studentId)));
  const row = await one(
    db,
    `SELECT p.id FROM person p JOIN organization_person_role m ON m.person_id=p.id
    WHERE m.school_id=$1 AND m.class_id=$2 AND m.person_id=$3 AND m.role=$4 AND m.active AND p.active
    FOR SHARE OF m,p`,
    [a.school, section, studentId || a.id, studentId ? "student" : a.role],
  );
  check(row);
}
export async function audit(db, a, section, action, id, status = 200) {
  await db.query(
    `INSERT INTO audit_event(request_id,school_id,credential_id,class_id,resource_id,action,outcome)
    VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6)`,
    [a.school, a.credential, section, id, action, status],
  );
}
