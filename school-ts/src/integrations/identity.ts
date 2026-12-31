// Identity providers are operator-configured. Never discover a provider from a request or JWT header.
import { createLocalJWKSet, jwtVerify, type JWTPayload } from "jose";
import { type Context, digest, fail, missing, randomToken } from "../core.ts";
import { check_rate, revoke, session } from "../local_identity.ts";

export function validUrl(
  value: unknown,
  local = false,
  allowQuery = false,
): value is string {
  if (
    typeof value !== "string" ||
    /[\\\s#]/.test(value) ||
    (!allowQuery && value.includes("?"))
  )
    return false;
  try {
    const u = new URL(value);
    return (
      !!u.hostname &&
      !u.username &&
      !u.password &&
      (u.protocol === "https:" ||
        (local &&
          u.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(u.hostname)))
    );
  } catch {
    return false;
  }
}
export const identifier = (v: unknown): v is string =>
  typeof v === "string" && /^[!-~]{1,255}$/.test(v);
export function authorized(claims: JWTPayload, client: string, nonce: string) {
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  return (
    claims.nonce === nonce &&
    identifier(claims.sub) &&
    audiences.every((a) => typeof a === "string") &&
    audiences.includes(client) &&
    ((audiences.length === 1 && claims.azp === undefined) ||
      claims.azp === client)
  );
}
export function denied(message: string): never {
  // Consuming a valid one-time challenge must survive a failed launch.
  throw Object.assign(new Error(message), { status: 401, commit: true });
}
const signInError = () =>
  denied(
    "School sign-in unsuccessful. Verify the account link and start again.",
  );
function settings() {
  const {
    OQ_OIDC_ISSUER: issuer,
    OQ_OIDC_CLIENT_ID: client,
    OQ_OIDC_CLIENT_SECRET: secret,
    OQ_OIDC_REDIRECT_URI: redirect,
  } = process.env;
  if (!validUrl(issuer) || !client || !secret || !validUrl(redirect, true))
    return null;
  return { issuer, client, secret, redirect };
}
type Provider = NonNullable<ReturnType<typeof settings>>;
function configured(): Provider {
  return settings() ?? fail(503, "School sign-in has not been configured");
}
async function request(url: string, opts: RequestInit = {}) {
  const response = await fetch(url, {
    ...opts,
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.body)
    throw new Error("Provider request failed");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 1048576) {
      await reader.cancel();
      throw new Error("Provider response too large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
async function metadata(p: Provider) {
  const config = await request(
    p.issuer.replace(/\/+$/, "") + "/.well-known/openid-configuration",
  );
  if (
    config.issuer !== p.issuer ||
    !["token_endpoint", "authorization_endpoint", "jwks_uri"].every((k) =>
      validUrl(config[k], false, true),
    )
  )
    throw new Error("Invalid provider metadata");
  return config;
}
function formEncode(value: string) {
  return new URLSearchParams({ v: value }).toString().slice(2);
}
async function subjectFor(
  p: Provider,
  challenge: any,
  code: string,
): Promise<string> {
  const { token_endpoint, jwks_uri } = await metadata(p);
  const basic = Buffer.from(
    formEncode(p.client) + ":" + formEncode(p.secret),
  ).toString("base64");
  const token = await request(token_endpoint, {
    method: "POST",
    headers: { authorization: "Basic " + basic, accept: "application/json" },
    body: new URLSearchParams({
      code,
      redirect_uri: p.redirect,
      grant_type: "authorization_code",
      code_verifier: challenge.verifier,
    }),
  });
  if (typeof token.id_token !== "string")
    throw new Error("Expected an ID token");
  const keys = createLocalJWKSet(await request(jwks_uri));
  const { payload } = await jwtVerify(token.id_token, keys, {
    algorithms: ["RS256", "ES256"],
    issuer: p.issuer,
    audience: p.client,
    clockTolerance: 30,
    requiredClaims: ["exp", "iat", "sub", "nonce"],
  });
  if (
    !authorized(payload, p.client, challenge.nonce) ||
    !Number.isInteger(payload.iat) ||
    payload.iat! > Date.now() / 1000 + 30
  )
    return signInError();
  return payload.sub!;
}

export async function oidc(c: Context) {
  const {
    cmd,
    db,
    a,
    p: { personId },
  } = c;
  if (c.op === "oidc_config") return { enabled: settings() !== null };
  if (c.op === "link_identity" || c.op === "unlink_identity") {
    a.require("admin", true);
    a.resource = personId;
    const found = await db.fetchval(
      `SELECT id FROM person WHERE school_id=$1 AND id=$2 AND active
        AND (role!='admin' OR id=$3) FOR UPDATE`,
      a.school,
      personId,
      a.person,
    );
    if (!found) missing();
    if (c.op === "unlink_identity") {
      if (
        await db.fetchval(
          "DELETE FROM oidc_identity WHERE person_id=$1 RETURNING person_id",
          personId,
        )
      )
        await revoke(db, personId);
    } else {
      const config = configured();
      let linked;
      try {
        linked = await db.fetchval(
          `INSERT INTO oidc_identity(school_id,person_id,issuer,subject)
           VALUES ($1,$2,$3,$4) ON CONFLICT(person_id) DO UPDATE SET subject=excluded.subject
           WHERE oidc_identity.subject=$4 AND oidc_identity.issuer=$3 RETURNING person_id`,
          a.school,
          personId,
          config.issuer,
          cmd.subject,
        );
      } catch (err: any) {
        if (err.code !== "23505") throw err;
      }
      if (!linked)
        fail(409, "Identity link conflict. Check the existing link first.");
    }
    return new Response(null, { status: 204 });
  }
  const config = configured();
  await check_rate(c, db);
  if (c.op === "oidc_start") {
    const school = await db.fetchval(
      "SELECT id FROM organization WHERE login_code=$1",
      cmd.schoolCode,
    );
    if (!school) denied("School sign-in unsuccessful");
    const { authorization_endpoint } = await metadata(config).catch(() =>
      fail(502, "School identity provider unavailable"),
    );
    const state = randomToken(),
      proof = randomToken(),
      nonce = randomToken(),
      verifier = randomToken();
    const auth = new URL(authorization_endpoint);
    for (const [key, value] of Object.entries({
      scope: "openid",
      response_type: "code",
      client_id: config.client,
      redirect_uri: config.redirect,
      state,
      nonce,
      code_challenge: digest(verifier).toString("base64url"),
      code_challenge_method: "S256",
    }))
      auth.searchParams.set(key, value);
    await db.execute("DELETE FROM oidc_login WHERE expires_at <= now()");
    await db.execute(
      `INSERT INTO oidc_login(state_hash,proof_hash,school_id,issuer,client_id,redirect_uri,nonce,verifier)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      digest(state),
      digest(proof),
      school,
      config.issuer,
      config.client,
      config.redirect,
      nonce,
      verifier,
    );
    if (c.browser) {
      c.browser.startOidc(proof);
      return { authorizationUrl: String(auth) };
    }
    return { authorizationUrl: String(auth), proof };
  }
  const challenge = await db.fetchrow(
    `DELETE FROM oidc_login WHERE state_hash=$1 AND proof_hash=$2 AND expires_at>now()
        AND issuer=$3 AND client_id=$4 AND redirect_uri=$5 RETURNING school_id,nonce,verifier`,
    digest(cmd.state),
    digest(cmd.proof),
    config.issuer,
    config.client,
    config.redirect,
  );
  if (!challenge) signInError();
  const subject = await subjectFor(config, challenge, cmd.code).catch(
    signInError,
  );
  const person = await db.fetchrow(
    `SELECT p.school_id,p.id person_id,p.role,p.display_name,NULL::uuid class_id
        FROM person p JOIN oidc_identity i ON p.id=i.person_id
        WHERE i.school_id=$1 AND i.issuer=$2 AND i.subject=$3 AND p.active FOR SHARE OF p,i`,
    challenge.school_id,
    config.issuer,
    subject,
  );
  if (!person) signInError();
  return session(db, c, person, "school_sign_in");
}
