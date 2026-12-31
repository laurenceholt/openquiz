import { randomInt } from "node:crypto";
import QRCode from "qrcode";
import { audit, check, digest, member, one, role, rows, secret, uuid, valid } from "./db.mjs";
import { provision } from "./seed.mjs";

const ownerCookie = "__Host-oq-school";
const studentCookie = "__Host-oq-student";
const expiry = (days) => days * 86400;
const cookie = (name, value, days) =>
  name + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + expiry(days);
const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function getCookie(req, name) {
  const token = (req.headers.get("cookie") || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(name + "="))
    ?.slice(name.length + 1);
  return token && /^[\w-]{43}$/.test(token) ? digest(token) : null;
}
export async function browser(db, req) {
  const device = getCookie(req, studentCookie);
  if (device) {
    const linked = await one(
      db,
      `SELECT d.school_id AS school,d.learner_id AS student
      FROM demo_phone d JOIN demo_school s USING(school_id)
      JOIN organization_person_role m ON m.class_id=d.class_id AND m.person_id=d.learner_id AND m.active
      JOIN person p ON p.id=d.learner_id AND p.active
      WHERE d.device_digest=$1 AND d.device_until>now() AND s.expires_at>now()
      FOR SHARE OF d,m,p,s`,
      [device],
    );
    return linked || { expired: true };
  }
  const owner = getCookie(req, ownerCookie);
  if (owner)
    return one(
      db,
      "SELECT school_id AS school FROM demo_school WHERE owner_digest=$1 AND expires_at>now() FOR SHARE",
      [owner],
    );
}
export async function identity(db, req) {
  const auth = req.headers.get("authorization");
  let a;
  if (auth) {
    const token = auth.match(/^Bearer ([\w-]{43})$/)?.[1];
    check(token, 401);
    a = await one(
      db,
      `SELECT c.person_id AS id,c.school_id AS school,c.id AS credential,c.agent_name AS agent,p.role
      FROM credential c JOIN person p ON p.id=c.person_id JOIN demo_school s ON s.school_id=c.school_id
      WHERE c.digest=$1 AND c.agent_name IS NOT NULL AND p.role='teacher' AND p.active AND s.expires_at>now()
      AND c.expires_at>now() AND c.revoked_at IS NULL FOR SHARE OF c,p,s`,
      [digest(token)],
    );
  } else {
    const profile = req.headers.get("x-oq-profile");
    const b = await browser(db, req);
    check(b?.school, 401, "Please reload to reconnect to your school.");
    check(uuid(profile) && (!b.student || b.student === profile), 403);
    a = await one(
      db,
      `SELECT p.id,p.school_id AS school,p.role,c.id AS credential
      FROM demo_profile d JOIN person p ON p.id=d.person_id JOIN credential c ON c.id=d.credential_id AND c.person_id=p.id
      WHERE p.active AND d.school_id=$1 AND p.id=$2 AND c.revoked_at IS NULL AND c.expires_at>now() FOR SHARE OF p,c`,
      [b.school, profile],
    );
  }
  check(a, 401, "The session has ended. Reload to reconnect.");
  return a;
}

export async function session(db, req, headers, fresh = false) {
  let b = await browser(db, req);
  if (b?.expired) return { expired: true };
  if (fresh) {
    check(b?.school && !b.student, 403);
    await db.query("UPDATE demo_school SET expires_at=now() WHERE school_id=$1", [b.school]);
    b = null;
  }
  if (!b) {
    const key = secret();
    b = { school: await provision(db, key) };
    headers.append("Set-Cookie", cookie(ownerCookie, key, 90));
  }
  const accounts = await rows(
    db,
    `SELECT p.id,p.display_name AS name,p.role,o.name AS school
    FROM demo_profile d JOIN person p ON p.id=d.person_id JOIN organization o ON o.id=p.school_id
    WHERE d.school_id=$1 AND p.active AND ($2::uuid IS NULL OR p.id=$2) ORDER BY d.position`,
    [b.school, b.student],
  );
  check(accounts.length, 401);
  return {
    school: accounts[0].school,
    paired: !!b.student,
    accounts: accounts.map(({ id, name, role }) => ({ id, name, role })),
  };
}

export async function pair(db, a, section, body, origin) {
  role(a, "teacher", true);
  const { learnerId, assignmentId } = body;
  valid(uuid(learnerId) && (!assignmentId || uuid(assignmentId)));
  await member(db, a, section, learnerId);
  if (assignmentId)
    check(
      await one(
        db,
        `SELECT 1 FROM assessment_registration r JOIN assessment_form f ON f.id=r.assignment_id
    WHERE f.class_id=$1 AND r.learner_id=$2 AND f.id=$3 AND f.status='active' FOR SHARE OF f`,
        [section, learnerId, assignmentId],
      ),
    );
  const code = Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join("");
  const info = await one(
    db,
    `INSERT INTO demo_phone (school_id,class_id,learner_id,issuer_id,assignment_id,code_digest,code_until)
    VALUES ($1,$2,$3,$4,$5,$6,now()+interval '15 minutes') ON CONFLICT (learner_id)
    DO UPDATE SET issuer_id=EXCLUDED.issuer_id,assignment_id=EXCLUDED.assignment_id,code_digest=EXCLUDED.code_digest,
      code_until=EXCLUDED.code_until, class_id=EXCLUDED.class_id
    RETURNING code_until AS "expiresAt", COALESCE(device_until>now(),false) AS connected`,
    [a.school, section, learnerId, a.id, assignmentId || null, digest(code)],
  );
  const url = origin + "/#join/" + code;
  const qr = await QRCode.toDataURL(url, { width: 320, margin: 4, errorCorrectionLevel: "M" });
  await audit(db, a, section, "issue_student_code", learnerId, 201);
  return { code, qr, ...info };
}

export async function join(db, headers, body) {
  const code = typeof body.code === "string" ? body.code.toUpperCase().replace(/[\s-]/g, "") : "";
  const invalid = "This code is invalid, expired or already used. Get a new code from the teacher.";
  check(code.length === 10, 400, invalid);
  const key = secret();
  // A single conditional update serializes competing claims. A replacement only
  // disconnects the previous device once the new device has actually joined.
  const target = await one(
    db,
    `UPDATE demo_phone d SET code_digest=NULL,code_until=NULL,
      device_digest=$2,device_until=LEAST(now()+interval '30 days',s.expires_at)
    FROM demo_school s WHERE d.code_digest=$1 AND d.code_until>now()
      AND s.school_id=d.school_id AND s.expires_at>now()
      AND EXISTS(SELECT 1 FROM organization_person_role m JOIN person p ON p.id=m.person_id
        WHERE m.class_id=d.class_id AND m.active AND p.active AND m.person_id=d.issuer_id AND m.role='teacher')
      AND EXISTS(SELECT 1 FROM organization_person_role m JOIN person p ON p.id=m.person_id
        WHERE m.class_id=d.class_id AND m.active AND p.active AND m.person_id=d.learner_id)
    RETURNING d.learner_id AS "learnerId",d.class_id AS "classId",
      (SELECT f.id FROM assessment_form f WHERE f.id=d.assignment_id AND f.status='active') AS "assignmentId"`,
    [digest(code), digest(key)],
  );
  check(target, 400, invalid);
  headers.append("Set-Cookie", cookie(studentCookie, key, 30));
  return target;
}

export async function unpair(db, a, section, id) {
  role(a, "teacher", true);
  valid(uuid(id));
  await member(db, a, section, id);
  await db.query(
    `UPDATE demo_phone SET code_digest=NULL,code_until=NULL,device_digest=NULL,device_until=NULL
    WHERE school_id=$1 AND class_id=$2 AND learner_id=$3`,
    [a.school, section, id],
  );
  await audit(db, a, section, "disconnect_student", id);
  return { ok: true };
}
export async function leave(db, req, headers) {
  await db.query("UPDATE demo_phone SET device_digest=NULL,device_until=NULL WHERE device_digest=$1", [
    getCookie(req, studentCookie),
  ]);
  headers.append("Set-Cookie", cookie(studentCookie, "", 0));
  return { ok: true };
}
