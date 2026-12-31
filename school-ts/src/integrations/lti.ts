import { createLocalJWKSet, jwtVerify } from "jose";
import { createPublicKey } from "node:crypto";
import { type Context, digest, fail, missing, randomToken } from "../core.ts";
import { check_rate, session } from "../local_identity.ts";
import { authorized, denied, identifier, validUrl } from "./identity.ts";

const claim = "https://purl.imsglobal.org/spec/lti/claim/";
const learner = "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner";
function reject(): never {
  return denied(
    "LTI launch unsuccessful. Check the learner and resource links, then start again.",
  );
}

function configured(schoolId?: string) {
  const {
    OQ_LTI_SCHOOL_ID: id,
    OQ_LTI_ISSUER: issuer,
    OQ_LTI_CLIENT_ID: client,
    OQ_LTI_DEPLOYMENT_ID: deployment,
    OQ_LTI_AUTH_URL: authorization,
    OQ_LTI_LAUNCH_URL: launch,
    OQ_LTI_PLAYER_URL: player,
    OQ_LTI_JWKS: raw,
  } = process.env;
  if (
    !id ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      id,
    ) ||
    !validUrl(issuer) ||
    !validUrl(authorization) ||
    !validUrl(launch) ||
    !validUrl(player) ||
    new URL(launch).origin !== new URL(player).origin ||
    !identifier(client) ||
    !identifier(deployment) ||
    !raw
  )
    fail(503, "LTI platform registration unavailable.");
  const school = id.toLowerCase();
  if (schoolId && school !== schoolId) missing();
  try {
    const { keys } = JSON.parse(raw);
    if (
      !Array.isArray(keys) ||
      !keys.length ||
      new Set(keys.map((k) => k.kid)).size !== keys.length
    )
      throw new Error();
    for (const k of keys) {
      if (
        k.kty !== "RSA" ||
        (k.alg ?? "RS256") !== "RS256" ||
        (k.use ?? "sig") !== "sig" ||
        typeof k.kid !== "string" ||
        !k.kid ||
        ["d", "p", "q", "dp", "dq", "qi", "oth"].some((field) =>
          Object.hasOwn(k, field),
        )
      )
        throw new Error();
      createPublicKey({ key: k, format: "jwk" });
    }
    // Preserve the exact existing registration ID so prior links survive a server migration.
    const serialize = (v: string) =>
      JSON.stringify(v).replace(
        /[\x7f-\uffff]/g,
        (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      );
    const registration = digest(
      "[" +
        [school, issuer, client, deployment].map(serialize).join(", ") +
        "]",
    );
    return {
      school,
      issuer,
      client,
      deployment,
      authorization,
      launch,
      player,
      keys: createLocalJWKSet({ keys }),
      registration,
    };
  } catch {
    return fail(503, "LTI platform registration unavailable.");
  }
}
type Platform = ReturnType<typeof configured>;

async function links(c: Context) {
  const {
    a,
    db,
    p: { personId, classId, assignmentId },
    cmd,
  } = c;
  const isStudent = c.op.endsWith("_student");
  if (isStudent) a.require("admin", true);
  const { registration } = configured(a.school);
  a.resource = isStudent ? personId : assignmentId;
  let saved;
  if (isStudent) {
    if (
      !(await db.fetchval(
        `SELECT id FROM person WHERE school_id=$1 AND id=$2 AND role='student' AND active FOR SHARE`,
        a.school,
        personId,
      ))
    )
      missing();
    if (c.op === "unlink_lti_student") {
      await db.execute(
        "DELETE FROM lti_identity WHERE registration=$1 AND person_id=$2",
        registration,
        personId,
      );
      await db.execute(
        "DELETE FROM lti_handoff WHERE registration=$1 AND person_id=$2",
        registration,
        personId,
      );
      await db.execute(
        "UPDATE credential SET revoked_at=now() WHERE person_id=$1 AND bound_assignment_id IS NOT NULL AND revoked_at IS NULL",
        personId,
      );
    } else {
      try {
        saved = await db.fetchval(
          `INSERT INTO lti_identity(school_id,registration,subject,person_id)
          VALUES($1,$2,$3,$4) ON CONFLICT(registration,subject) DO UPDATE SET person_id=excluded.person_id
          WHERE lti_identity.person_id=excluded.person_id RETURNING person_id`,
          a.school,
          registration,
          cmd.subject,
          personId,
        );
      } catch (error: any) {
        if (error.code !== "23505") throw error;
      }
      if (!saved)
        fail(
          409,
          "LTI identity already linked. Check the existing link first.",
        );
    }
  } else if (c.op === "unlink_lti_resource") {
    const link = await db.fetchval(
      `DELETE FROM lti_resource WHERE registration=$1
        AND class_id=$2 AND assignment_id=$3 RETURNING resource_id`,
      registration,
      classId,
      assignmentId,
    );
    if (link) {
      await db.execute(
        "DELETE FROM lti_handoff WHERE registration=$1 AND assignment_id=$2",
        registration,
        assignmentId,
      );
      await db.execute(
        "UPDATE credential SET revoked_at=now() WHERE bound_assignment_id=$1 AND revoked_at IS NULL",
        assignmentId,
      );
    }
  } else {
    if (
      !(await db.fetchval(
        `SELECT id FROM assessment_form WHERE school_id=$1 AND
      class_id=$2 AND id=$3 AND status='active' FOR SHARE`,
        a.school,
        classId,
        assignmentId,
      ))
    )
      missing();
    try {
      saved = await db.fetchval(
        `INSERT INTO lti_resource(school_id,registration,resource_id,class_id,assignment_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(registration,resource_id) DO UPDATE SET assignment_id=excluded.assignment_id
        WHERE lti_resource.assignment_id=excluded.assignment_id RETURNING assignment_id`,
        a.school,
        registration,
        cmd.resourceLinkId,
        classId,
        assignmentId,
      );
    } catch (error: any) {
      if (error.code !== "23505") throw error;
    }
    if (!saved)
      fail(409, "Resource already linked. Check the existing link first.");
  }
  return new Response(null, { status: 204 });
}

async function fields(req: Request) {
  let query = new URL(req.url).searchParams;
  if (req.method === "POST") {
    if (
      req.headers.get("content-type")?.split(";")[0].trim() !==
      "application/x-www-form-urlencoded"
    )
      fail(415, "Expected an application/x-www-form-urlencoded body.");
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > 65536) fail(413, "LTI message too large.");
    try {
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (raw.split("&").some((k) => !k.includes("="))) reject();
      decodeURIComponent(raw);
      query = new URLSearchParams(raw);
    } catch {
      reject();
    }
  }
  const params = Object.fromEntries(query);
  if (
    query.size > 25 ||
    Object.keys(params).length !== query.size ||
    Object.values(params).some((v) => v.length > 32768)
  )
    reject();
  return params;
}
const name = (token: string) =>
  "__Host-oq-lti-" + digest(token).toString("hex").slice(0, 24);
const cookie = (token: string, proof = "") =>
  name(token) +
  "=" +
  proof +
  "; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=" +
  (proof ? "300" : "0");
function redirect(url: string, token: string) {
  const proof = randomToken();
  const response = new Response(null, {
    status: 303,
    headers: {
      location: url,
      "Referrer-Policy": "no-referrer",
      "Set-Cookie": cookie(token, proof),
      "Cache-Control": "no-store",
    },
  });
  return { response, proof: digest(proof) };
}
function binding(req: Request, token: string) {
  const prefix = name(token) + "=";
  const matches = (req.headers.get("cookie") ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((p) => p.startsWith(prefix));
  const proof = matches[0]?.slice(prefix.length);
  if (matches.length !== 1 || !proof || !/^[a-zA-Z0-9_-]{43}$/.test(proof))
    reject();
  return digest(proof);
}
async function initiate(c: Context, p: Platform) {
  const params = await fields(c.req);
  if (
    params.iss !== p.issuer ||
    !params.login_hint ||
    params.target_link_uri !== p.launch ||
    (params.client_id ?? p.client) !== p.client ||
    (params.lti_deployment_id ?? p.deployment) !== p.deployment
  )
    reject();
  const state = randomToken(),
    nonce = randomToken();
  const query = new URLSearchParams({
    scope: "openid",
    response_type: "id_token",
    client_id: p.client,
    redirect_uri: p.launch,
    login_hint: params.login_hint,
    state,
    response_mode: "form_post",
    nonce,
    prompt: "none",
  });
  if (params.lti_message_hint !== undefined)
    query.set("lti_message_hint", params.lti_message_hint);
  const { response, proof } = redirect(p.authorization + "?" + query, state);
  await check_rate(c, c.db);
  await c.db.execute("DELETE FROM lti_challenge WHERE expires_at<=now()");
  await c.db.execute("DELETE FROM lti_handoff WHERE expires_at<=now()");
  await c.db.execute(
    "INSERT INTO lti_challenge(state_hash,registration,proof_hash,nonce) VALUES($1,$2,$3,$4)",
    digest(state),
    p.registration,
    proof,
    nonce,
  );
  return response;
}
async function verify(raw: string, p: Platform, nonce: string) {
  const { payload: t, protectedHeader: h } = await jwtVerify(raw, p.keys, {
    algorithms: ["RS256"],
    issuer: p.issuer,
    audience: p.client,
    requiredClaims: ["iat", "exp", "sub", "nonce"],
    clockTolerance: 15,
  });
  const time = Date.now() / 1000;
  const roles = t[claim + "roles"],
    resource = (t[claim + "resource_link"] as { id?: unknown })?.id;
  if (
    typeof h.kid !== "string" ||
    !h.kid ||
    "jwk" in h ||
    "jku" in h ||
    "x5u" in h ||
    !authorized(t, p.client, nonce) ||
    !Number.isInteger(t.iat) ||
    !Number.isInteger(t.exp) ||
    !(t.iat! > time - 315 && t.iat! <= time + 15 && t.exp! > t.iat!) ||
    t[claim + "message_type"] !== "LtiResourceLinkRequest" ||
    t[claim + "version"] !== "1.3.0" ||
    t[claim + "target_link_uri"] !== p.launch ||
    t[claim + "deployment_id"] !== p.deployment ||
    !Array.isArray(roles) ||
    !roles.includes(learner) ||
    !identifier(resource)
  )
    reject();
  return { subject: t.sub!, resource };
}

async function registered(
  c: Context,
  p: Platform,
  subject: string,
  resource: string,
) {
  return (
    (await c.db.fetchrow(
      `SELECT p.id AS person_id,p.school_id,p.display_name,p.role,
        m.class_id,r.assignment_id,now()+interval '2 hours' AS valid_until
        FROM lti_identity i JOIN person p ON p.id=i.person_id
        JOIN lti_resource r ON r.registration=i.registration AND r.school_id=i.school_id
        JOIN live_registration a ON a.assignment_id=r.assignment_id AND a.learner_id=p.id
        JOIN assessment_form f ON f.id=r.assignment_id
        JOIN organization_person_role m ON m.person_id=p.id AND m.class_id=r.class_id
        WHERE i.school_id=$1 AND i.registration=$2 AND i.subject=$3 AND r.resource_id=$4
          AND f.status='active' AND p.active AND p.role='student' AND m.active AND m.role='student'
        FOR SHARE OF i,p,r,a,f,m`,
      p.school,
      p.registration,
      subject,
      resource,
    )) ?? reject()
  );
}

export async function lti(c: Context) {
  if (!c.op.startsWith("lti_")) return links(c);
  const p = configured();
  if (c.op === "lti_login" || c.op === "lti_login_post") return initiate(c, p);
  if (c.op === "lti_launch") {
    const { state, id_token } = await fields(c.req);
    if (!state || !id_token) reject();
    const proof = binding(c.req, state);
    await check_rate(c, c.db);
    const nonce = await c.db.fetchval(
      `DELETE FROM lti_challenge WHERE state_hash=$1 AND registration=$2
      AND proof_hash=$3 AND expires_at>now() RETURNING nonce`,
      digest(state),
      p.registration,
      proof,
    );
    if (!nonce) reject();
    const { subject, resource } = await verify(id_token, p, nonce).catch(
      reject,
    );
    const record = await registered(c, p, subject, resource);
    const code = randomToken();
    const handoff = redirect(p.player + "#lti=" + code, code);
    handoff.response.headers.append("Set-Cookie", cookie(state));
    await c.db.execute(
      `INSERT INTO lti_handoff(code_hash,registration,proof_hash,person_id,assignment_id,subject,resource_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      digest(code),
      p.registration,
      handoff.proof,
      record.person_id,
      record.assignment_id,
      subject,
      resource,
    );
    return handoff.response;
  }
  const { code } = c.cmd;
  const proof = binding(c.req, code);
  await check_rate(c, c.db);
  const prior = await c.db.fetchrow(
    `DELETE FROM lti_handoff WHERE code_hash=$1 AND registration=$2
            AND proof_hash=$3 AND expires_at>now() RETURNING *`,
    digest(code),
    p.registration,
    proof,
  );
  if (!prior) reject();
  const record = await registered(c, p, prior.subject, prior.resource_id);
  if (
    record.person_id !== prior.person_id ||
    record.assignment_id !== prior.assignment_id
  )
    reject();
  const login = await session(c.db, c, record, "lti_resource_launch");
  await c.db.execute(
    c.browser
      ? "UPDATE credential SET bound_assignment_id=$2 WHERE id=$1"
      : "UPDATE credential SET bound_assignment_id=$2 WHERE digest=$1",
    c.browser ? login.credentialId : digest(login.token),
    record.assignment_id,
  );
  return Response.json(
    { ...login, assignmentId: record.assignment_id },
    { headers: { "Set-Cookie": cookie(code), "Cache-Control": "no-store" } },
  );
}
