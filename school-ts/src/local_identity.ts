import {
  type Actor,
  type DB,
  type Context,
  fail,
  missing,
  present,
  same,
  digest,
  contains,
  range,
  choice,
  issue,
  randomToken,
  hash_secret,
} from "./core.ts";
import { timingSafeEqual, randomInt } from "node:crypto";
const iconsList = [
  "sun",
  "moon",
  "star",
  "cat",
  "dog",
  "fish",
  "apple",
  "tree",
  "bus",
  "ball",
  "house",
  "book",
  "flower",
  "bird",
  "shoe",
  "key",
];
const _CODE_SYMBOLS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
async function countLogin(conn: DB, key: Buffer, limit: number) {
  const attempts = await conn.fetchval(
    `INSERT INTO login_throttle(network_hash,attempts,expires_at)
       VALUES ($1,1,now()+interval '1 minute')
       ON CONFLICT(network_hash) DO UPDATE SET attempts=login_throttle.attempts+1
       RETURNING attempts`,
    key,
  );
  if (attempts > limit)
    fail(429, "Too many sign-in requests. Try again shortly.");
}

export async function check_rate(request: Context, conn: DB) {
  await conn.execute("DELETE FROM login_throttle WHERE expires_at <= now()");
  const card = request.op === "learner_login";
  await countLogin(
    conn,
    digest(card ? request.ip : "staff/" + request.ip),
    card ? 600 : 240,
  );
  if (card) {
    // Count unresolved attempts against the original failed-guess budget.
    // Return the slot only after rechecking the credential under lock.
    await countLogin(conn, digest("pending/" + request.ip), 240);
    await countLogin(conn, digest("card/" + request.cmd.joinCode), 12);
  }
}
export async function session(
  conn: any,
  request: Context,
  record: any,
  action: any,
): Promise<any> {
  let cls: any, login: any, until: any;
  cls = record.class_id;
  login = await issue(
    conn,
    record.school_id,
    record.person_id,
    present(same(record.role, "student")) ? 2 : 8,
    null,
    null,
    request.browser?.namespace,
  );
  until = login.expiresAt;
  if (present(cls)) {
    until = await conn.fetchval(
      `UPDATE credential SET bound_class_id=$2,school_card=$4,
            expires_at=least(expires_at,$3) WHERE id=$1 RETURNING expires_at`,
      login.id,
      record.school_wide ? null : cls,
      record.valid_until,
      !!record.school_wide,
    );
  }
  await conn.execute(
    `INSERT INTO audit_event(request_id,school_id,credential_id,
            class_id,action,outcome) VALUES($1,$2,$3,$4,$5,200)`,
    request.id,
    record.school_id,
    login.id,
    cls,
    action,
  );
  if (request.browser) await request.browser.login(conn, login);
  return {
    ...(request.browser ? { credentialId: login.id } : { token: login.token }),
    expiresAt: until,
    schoolId: record.school_id,
    personId: record.person_id,
    displayName: record.display_name,
    role: record.role,
    classId: cls,
  };
}
async function authenticate(request: Context, cmd: any): Promise<any> {
  const card = cmd.joinCode != null;
  const conn = request.db;
  await check_rate(request, conn);
  const lookup = card
    ? `SELECT l.*,p.display_name, coalesce(l.locked_until>now(),false) AS locked
      FROM learner_card l JOIN person p ON p.id=l.person_id
      JOIN organization_person_role m ON m.class_id=l.class_id AND m.person_id=p.id
      JOIN course_section c ON c.id=l.class_id
      WHERE (l.school_wide OR c.archived_at IS NULL) AND l.code_hash=$1 AND l.valid_until>now() AND p.active AND m.active AND p.role='student'`
    : `SELECT l.*,p.display_name,p.role,NULL::uuid class_id,
       coalesce(l.locked_until>now(),false) AS locked
       FROM local_account l JOIN person p ON p.id=l.person_id
       JOIN organization o ON o.id=l.school_id WHERE o.login_code=$1 AND l.username=$2
       AND l.secret_hash IS NOT NULL AND p.active AND p.role IN ('teacher','admin')`;
  const args = card ? [digest(cmd.joinCode)] : [cmd.schoolCode, cmd.username];
  const initial = await conn.fetchrow(lookup, ...args);
  const secret = card ? (cmd.pin ?? cmd.icons.join("/")) : cmd.password;
  const { candidate, replacement } = await request.outsideLoginTransaction!(
    async () => {
      const [, candidate] = await hash_secret(secret, initial?.salt);
      const replacement =
        cmd.newPassword != null ? await hash_secret(cmd.newPassword) : null;
      return { candidate, replacement };
    },
  );
  // Membership, secret, expiry and lockout could all have changed while hashing.
  const record = await conn.fetchrow(
    lookup +
      (card
        ? " FOR SHARE OF p,m FOR UPDATE OF l"
        : " FOR SHARE OF p FOR UPDATE OF l"),
    ...args,
  );
  if (
    initial &&
    record &&
    record.person_id === initial.person_id &&
    !record.locked &&
    timingSafeEqual(record.salt, initial.salt) &&
    timingSafeEqual(record.secret_hash, initial.secret_hash)
  ) {
    const valid = timingSafeEqual(record.secret_hash, candidate);
    const failures = record.locked_until ? 0 : record.failures;
    const target = card ? "learner_card" : "local_account";
    const key = card ? "code_hash" : "person_id";
    await conn.execute(
      `UPDATE ${target} SET failures=$2,locked_until=
       CASE WHEN $2::int>=5 THEN now()+interval '15 minutes' END WHERE ${key}=$1`,
      card ? record.code_hash : record.person_id,
      valid ? 0 : failures + 1,
    );
    if (valid) {
      if (card)
        await conn.execute(
          "UPDATE login_throttle SET attempts=greatest(0,attempts-1) WHERE network_hash=$1",
          digest("pending/" + request.ip),
        );
      if (replacement) {
        await conn.execute(
          "UPDATE local_account SET salt=$2,secret_hash=$3,recovery_hash=NULL,recovery_until=NULL WHERE person_id=$1",
          record.person_id,
          ...replacement,
        );
        await revoke(conn, record.person_id);
      }
      return session(
        conn,
        request,
        record,
        replacement
          ? "password_changed"
          : card
            ? "card_sign_in"
            : "staff_sign_in",
      );
    }
  }
  fail(401, "Sign-in unsuccessful. Check the details or try again later.");
}
export async function staff_login(request: Context, cmd: any): Promise<any> {
  return await authenticate(request, cmd);
}
export async function change_password(
  request: Context,
  cmd: any,
): Promise<any> {
  return await authenticate(request, cmd);
}
export async function learner_login(request: Context, cmd: any): Promise<any> {
  return await authenticate(request, cmd);
}
export async function logout(a: Actor): Promise<any> {
  await a.db.execute(
    "UPDATE credential SET revoked_at=now() WHERE id=$1",
    a.credential,
  );
  return null;
}
export async function revoke(
  db: any,
  person: any,
  cls: any = null,
): Promise<any> {
  await db.execute(
    `UPDATE credential SET revoked_at=now() WHERE person_id=$1
        AND revoked_at IS NULL AND ($2::uuid IS NULL OR bound_class_id=$2)`,
    person,
    cls,
  );
}
export async function reset_staff(
  a: Actor,
  personId: string,
  cmd: any,
  role: "teacher" | "admin" = "teacher",
): Promise<any> {
  let code: any, school: any, until: any;
  a.require("admin", true);
  a.resource = personId;
  school = await a.db.fetchrow(
    `SELECT o.login_code FROM person p
        JOIN organization o ON p.school_id=o.id WHERE p.school_id=$1 AND p.id=$2
        AND p.role=$3 AND p.active FOR UPDATE OF p`,
    a.school,
    personId,
    role,
  );
  if (!present(school)) {
    missing();
  }
  if (!present(school.login_code)) {
    fail(409, "Configure a school code before issuing staff invitations");
  }
  code = randomToken(32);
  try {
    until = await a.db.fetchval(
      `INSERT INTO local_account(school_id,person_id,username,
            activation_hash,activation_until) VALUES($1,$2,$3,$4,now()+interval '7 days')
            ON CONFLICT(person_id) DO UPDATE SET username=$3,salt=NULL,secret_hash=NULL,recovery_hash=NULL,recovery_until=NULL,
            activation_hash=$4,activation_until=excluded.activation_until,failures=0,locked_until=NULL
            RETURNING activation_until`,
      a.school,
      personId,
      cmd.username,
      digest(code),
    );
  } catch (exc: any) {
    if (exc.code !== "23505") throw exc;
    fail(409, "Username already in use");
  }
  await revoke(a.db, personId);
  return {
    schoolCode: school.login_code,
    username: cmd.username,
    activationCode: code,
    expiresAt: until,
  };
}
export async function activate_staff(request: Context, cmd: any): Promise<any> {
  let conn: any, hashed: any, row: any, salt: any;
  conn = request.db;
  await check_rate(request, conn);
  row = await conn.fetchrow(
    `SELECT l.school_id,l.person_id,p.role,p.display_name,
                NULL::uuid class_id FROM local_account l JOIN person p ON p.id=l.person_id
                WHERE l.activation_hash=$1 AND l.activation_until>now() AND p.active AND p.role IN ('teacher','admin')
                FOR SHARE OF p FOR UPDATE OF l`,
    digest(cmd.activationCode),
  );
  if (!present(row)) {
    fail(401, "Activation code unavailable or expired");
  }
  [salt, hashed] = await hash_secret(cmd.password);
  await conn.execute(
    `UPDATE local_account SET salt=$2,secret_hash=$3,
                activation_hash=NULL,activation_until=NULL WHERE person_id=$1`,
    row.person_id,
    salt,
    hashed,
  );
  return await session(conn, request, row, "activate_staff");
}
export async function issue_card(
  a: Actor,
  classId: string,
  learnerId: string,
  cmd: any,
): Promise<any> {
  let code: any, hashed: any, icons: any, pin: any, salt: any, until: any;
  if (present(a.agent != null || !contains(["teacher", "admin"], a.role))) {
    fail(
      403,
      "Only a signed-in teacher or administrator can issue student cards",
    );
  }
  await a.db.fetchval(
    "SELECT 1 FROM person WHERE school_id=$1 AND id=$2 AND role='student' FOR UPDATE",
    a.school,
    learnerId,
  );
  await a.require_student(classId, learnerId);
  await a.db.execute(
    "DELETE FROM learner_card WHERE school_id=$1 AND person_id=$2",
    a.school,
    learnerId,
  );
  a.resource = learnerId;
  code = range(8)
    .map((_: any) => choice(_CODE_SYMBOLS))
    .join("");
  pin = present(same(cmd.mode, "pin"))
    ? `${randomInt(1000000).toString().padStart(6, "0")}`
    : null;
  icons = present(same(cmd.mode, "icons"))
    ? range(4).map((_: any) => choice(iconsList))
    : null;
  [salt, hashed] = await hash_secret(
    present(pin != null) ? pin : icons.join("/"),
  );
  try {
    until = await a.db.fetchval(
      `INSERT INTO learner_card(school_id,class_id,person_id,
                code_hash,salt,secret_hash,mode,valid_until,school_wide)
            SELECT $1,$2,$3,$4,$5,$6,$7,
              coalesce((card_expiry::timestamp + interval '1 day -1 millisecond') AT TIME ZONE 'UTC',now()+interval '1 year'),true
              FROM organization WHERE id=$1
            RETURNING valid_until`,
      a.school,
      classId,
      learnerId,
      digest(code),
      salt,
      hashed,
      cmd.mode,
    );
  } catch (exc: any) {
    if (exc.code !== "23505") throw exc;
    fail(409, "Card issuance conflict. Try issuing again.");
  }
  if (new Date(until).getTime() <= Date.now())
    fail(409, "Ask an administrator to update the card expiry date.");
  await a.db.execute(
    "UPDATE credential SET revoked_at=now() WHERE person_id=$1 AND revoked_at IS NULL AND (school_card OR (bound_class_id IS NOT NULL AND bound_assignment_id IS NULL))",
    learnerId,
  );
  return {
    classId: classId,
    learnerId: learnerId,
    joinCode: code,
    icons: icons,
    pin: pin,
    expiresAt: until,
  };
}
