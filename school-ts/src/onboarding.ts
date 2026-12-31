import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import {
  type DB,
  type Context,
  digest,
  fail,
  hash_secret,
  randomToken,
} from "./core.ts";
import { revoke, session } from "./local_identity.ts";
import { create_person, enroll_learner } from "./directory.ts";
import contract from "../../docs/openapi.json" with { type: "json" };

const { schoolCode, username, password } =
  contract.components.schemas.Login.properties;
const text = { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" };
const token = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{43}$",
  writeOnly: true,
};
export const classParam = {
  name: "classId",
  in: "path" as const,
  required: true,
  schema: { type: "string", format: "uuid" },
};
export function endpoint(
  operationId: string,
  summary: string,
  properties: Record<string, unknown> | null,
  status = 200,
  personal = true,
  parameters: (typeof classParam)[] = [],
  response: object = { type: "object" },
) {
  return {
    operationId,
    summary,
    parameters,
    security: personal ? [{ HTTPBearer: [] }] : [],
    ...(properties && {
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              additionalProperties: false,
              properties,
              required: Object.keys(properties),
            },
          },
        },
      },
    }),
    responses: {
      [status]: {
        description: summary,
        ...(status !== 204 && {
          content: { "application/json": { schema: response } },
        }),
      },
    },
  };
}
export const onboardingPaths = {
  "/api/v1/auth/signup": {
    post: endpoint(
      "signup",
      "Redeem the emailed invitation and create the first class",
      {
        schoolCode,
        username,
        password,
        token,
        name: text,
        school: text,
        title: text,
        subject: text,
      },
      201,
      false,
    ),
  },
  "/api/v1/auth/forgot": {
    post: endpoint(
      "forgot",
      "Request password recovery",
      { schoolCode, username },
      204,
      false,
    ),
  },
  "/api/v1/auth/reset": {
    post: endpoint(
      "reset_password",
      "Redeem a recovery link",
      { token, password },
      204,
      false,
    ),
  },
  "/api/v1/admin/classes/{classId}/students": {
    post: endpoint(
      "paste_students",
      "Add students from a list of names",
      { names: { type: "array", minItems: 1, maxItems: 250, items: text } },
      200,
      true,
      [classParam],
    ),
  },
};

async function emailLink(
  address: string,
  purpose: "invite" | "reset",
  key: string,
) {
  const {
    OQ_PUBLIC_ORIGIN: origin,
    OQ_SMTP_HOST: host,
    OQ_SMTP_PORT: port = "587",
    OQ_MAIL_FROM: from,
    OQ_SMTP_USER: user,
    OQ_SMTP_PASSWORD: pass,
  } = process.env;
  if (
    !origin ||
    !host ||
    !from ||
    !/^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(address)
  )
    throw Error("Invalid email configuration");
  const base = new URL(origin);
  if (
    base.origin !== origin ||
    (base.protocol !== "https:" && base.hostname !== "127.0.0.1")
  )
    throw Error("Invalid origin");
  const mail = nodemailer.createTransport({
    host,
    port: Number(port),
    secure: port === "465",
    requireTLS: host !== "127.0.0.1",
    auth: user ? { user, pass } : undefined,
    connectionTimeout: 5000,
    socketTimeout: 10000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const subject =
    purpose === "invite"
      ? "Set up your Open Quiz school"
      : "Reset your Open Quiz password";
  try {
    await mail.sendMail({
      from,
      to: address,
      subject,
      text:
        subject +
        " using this private, single-use link within " +
        (purpose === "invite" ? "seven days" : "30 minutes") +
        ".\n\n" +
        origin +
        "/#" +
        purpose +
        "=" +
        key +
        "\n\nIf you did not expect this email, ignore it.",
    });
  } finally {
    mail.close();
  }
}

const pastePath = "/api/v1/admin/classes/{classId}/students";
export const pastePaths = { [pastePath]: onboardingPaths[pastePath] };

// Only the installation operator can approve an invitation. No HTTP route mints one.
export async function invite(db: DB) {
  const email = process.env.OQ_INVITE_EMAIL?.trim();
  if (!email || email.length > 254)
    throw Error("Supply one invitation address");
  const key = randomToken();
  await db.execute(
    "INSERT INTO school_invitation(email,token_hash) VALUES($1,$2) ON CONFLICT(email) DO UPDATE SET token_hash=excluded.token_hash,valid_until=excluded.valid_until",
    email,
    digest(key),
  );
  await emailLink(email, "invite", key);
}

async function throttle(c: Context) {
  const keys: [string, number][] = [["ip:" + c.ip, 20]];
  if (c.op === "forgot")
    keys.push(["account:" + c.cmd.schoolCode + ":" + c.cmd.username, 5]);
  for (const [key, limit] of keys) {
    const attempts = await c.db.fetchval(
      `INSERT INTO login_throttle(network_hash,attempts,expires_at)
 VALUES($1,1,now()+interval '15 minutes') ON CONFLICT(network_hash) DO UPDATE
 SET attempts=CASE WHEN login_throttle.expires_at<=now() THEN 1 ELSE login_throttle.attempts+1 END,
 expires_at=CASE WHEN login_throttle.expires_at<=now() THEN excluded.expires_at ELSE login_throttle.expires_at END RETURNING attempts`,
      digest(c.op + ":" + key),
    );
    if (attempts > limit)
      fail(429, "Too many attempts. Please try again later.");
  }
}
function expired(): never {
  throw Object.assign(
    new Error("This link has expired or already been used."),
    { status: 401, commit: true },
  );
}
async function signup(c: Context) {
  await throttle(c);
  const { db, cmd } = c;
  const hash = digest(cmd.token);
  const email = await db.fetchval(
    "SELECT email FROM school_invitation WHERE token_hash=$1 AND valid_until>now() FOR UPDATE",
    hash,
  );
  if (!email) expired();
  const school = await db.fetchval(
    "INSERT INTO organization(name,login_code) VALUES($1,$2) ON CONFLICT(login_code) DO NOTHING RETURNING id",
    cmd.school.trim(),
    cmd.schoolCode,
  );
  if (!school) fail(409, "Choose another school code.");
  const person = await db.fetchval(
    "INSERT INTO person(school_id,display_name,role) VALUES($1,$2,'admin') RETURNING id",
    school,
    cmd.name.trim(),
  );
  const [salt, secret] = await hash_secret(cmd.password);
  await db.execute(
    "INSERT INTO local_account(school_id,person_id,username,salt,secret_hash,verified_email) VALUES($1,$2,$3,$4,$5,$6)",
    school,
    person,
    cmd.username,
    salt,
    secret,
    email,
  );
  const id = await db.fetchval(
    "INSERT INTO course_section(school_id,title,subject,external_id) VALUES($1,$2,$3,$4) RETURNING id",
    school,
    cmd.title,
    cmd.subject.trim(),
    randomUUID(),
  );
  await db.execute(
    "INSERT INTO organization_person_role(school_id,class_id,person_id,role) VALUES($1,$2,$3,'teacher')",
    school,
    id,
    person,
  );
  await db.execute("DELETE FROM school_invitation WHERE token_hash=$1", hash);
  return session(
    db,
    c,
    {
      school_id: school,
      person_id: person,
      display_name: cmd.name.trim(),
      role: "admin",
      class_id: null,
    },
    "signup",
  );
}
async function forgot(c: Context) {
  await throttle(c);
  const record = await c.db.fetchrow(
    `SELECT l.person_id,l.verified_email FROM local_account l JOIN person p ON p.id=l.person_id JOIN organization o ON o.id=l.school_id WHERE o.login_code=$1 AND l.username=$2 AND l.verified_email IS NOT NULL AND p.active AND l.secret_hash IS NOT NULL FOR UPDATE OF l`,
    c.cmd.schoolCode,
    c.cmd.username,
  );
  if (record) {
    const key = randomToken();
    try {
      await emailLink(record.verified_email, "reset", key);
    } catch {
      console.error("Open Quiz could not deliver a password reset email.");
      return null;
    }
    await c.db.execute(
      "UPDATE local_account SET recovery_hash=$1,recovery_until=now()+interval '30 minutes' WHERE person_id=$2",
      digest(key),
      record.person_id,
    );
  }
  return null;
}
async function reset_password(c: Context) {
  await throttle(c);
  const person = await c.db.fetchval(
    `SELECT l.person_id FROM local_account l JOIN person p ON p.id=l.person_id WHERE p.active AND recovery_hash=$1 AND recovery_until>now() FOR UPDATE OF l`,
    digest(c.cmd.token),
  );
  if (!person) expired();
  const [salt, secret] = await hash_secret(c.cmd.password);
  await c.db.execute(
    "UPDATE local_account SET salt=$1,secret_hash=$2,recovery_hash=NULL,recovery_until=NULL,failures=0,locked_until=NULL WHERE person_id=$3",
    salt,
    secret,
    person,
  );
  await revoke(c.db, person);
  return null;
}
async function paste_students(c: Context) {
  c.a.require("admin");
  for (const name of c.cmd.names) {
    const student = await create_person(c.a, {
      displayName: name.trim(),
      role: "student",
      externalId: randomUUID(),
    });
    await enroll_learner(c.a, c.p.classId, student.id);
  }
  return { count: c.cmd.names.length };
}
export const onboarding = { signup, forgot, reset_password, paste_students };
