import { type Actor, type DB, digest, fail } from "./core.ts";
import { endpoint } from "./onboarding.ts";

// Explicit opt-in for the same-origin school UI. The IDs echoed by active
// pages are public, and cannot authenticate without the HttpOnly cookie.
export const browserPaths = {
  "/api/v1/auth/session": {
    get: endpoint(
      "browser_session",
      "Resume the school page's current session, if any. Browser only.",
      null,
      200,
      false,
    ),
  },
};

const challenge = "__Host-oq-oidc";
const cookie = (key: string, value = "", ttl = "") =>
  key +
  "=" +
  value +
  "; Path=/; HttpOnly; Secure; SameSite=Strict" +
  (value ? ttl : "; Max-Age=0");
function read(req: Request, key: string) {
  const matches = (req.headers.get("cookie") ?? "")
    .split(";")
    .map((x) => x.trim())
    .filter((x) => x.startsWith(key + "="));
  const value = matches[0]?.slice(key.length + 1);
  return matches.length === 1 && value && /^[A-Za-z0-9_-]{43}$/.test(value)
    ? value
    : null;
}
export function schoolBrowser(req: Request, op: string) {
  const id = req.headers.get("X-Open-Quiz-Browser");
  if (id === null) {
    if (op === "browser_session") fail(403);
    return;
  }
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  const expected = process.env.OQ_PUBLIC_ORIGIN || new URL(req.url).origin;
  // No CORS and no simple requests. Validate writes even on browsers
  // without Fetch Metadata, and reject sibling origins on the same site.
  if (
    req.headers.has("authorization") ||
    (site !== null && site !== "same-origin") ||
    ((req.method !== "GET" || origin !== null) && origin !== expected)
  )
    fail(403);
  // A connector asks the teacher to sign in separately. Its short-lived
  // approval page must never replace or revoke the main classroom session.
  const approval = id.startsWith("approval:");
  if (
    approval &&
    !["staff_login", "identity", "approve_connector", "logout"].includes(op)
  )
    fail(403);
  const name = approval ? "__Host-oq-approval" : "__Host-oq-session";
  const namespace = approval ? "school approval " : "school browser ";
  const previous = read(req, name);
  const cookies: string[] = [];
  return {
    namespace,
    id: approval ? id.slice("approval:".length) : id,
    cookies,
    // Separate the cookie and API credential namespaces at the digest.
    secret: previous ? namespace + previous : null,
    async login(db: DB, grant: { token: string }) {
      if (previous)
        await db.execute(
          "UPDATE credential SET revoked_at=now() WHERE digest=$1 AND revoked_at IS NULL",
          digest(namespace + previous),
        );
      cookies.push(cookie(name, grant.token));
    },
    logout() {
      cookies.push(cookie(name));
    },
    startOidc(proof: string) {
      cookies.push(cookie(challenge, proof, "; Max-Age=300"));
    },
    finishOidc() {
      const proof = read(req, challenge);
      if (!proof) fail(401, "School sign-in expired. Please try again.");
      cookies.push(cookie(challenge));
      return proof;
    },
  };
}
export async function resume(a: Actor) {
  return a.db.fetchrow(
    `SELECT c.school_id AS "schoolId",c.person_id AS "personId",
    p.display_name AS "displayName",p.role,c.id AS "credentialId",c.expires_at AS "expiresAt",
    c.bound_class_id AS "classId",c.bound_assignment_id AS "assignmentId"
    FROM credential c JOIN person p ON p.id=c.person_id WHERE c.id=$1`,
    a.credential,
  );
}
