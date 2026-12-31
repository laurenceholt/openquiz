import type { Pool } from "pg";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { approve_agent } from "./access_routes.ts";
import { connect } from "./agent.ts";
import { type Context, DB, digest, fail, randomToken } from "./core.ts";
import { endpoint } from "./onboarding.ts";

const start = "/oauth/authorize",
  discovery = "/.well-known/oauth-protected-resource";
export const connectorPath = (path: string) =>
  path === "/mcp" ||
  path.startsWith("/oauth/") ||
  path.startsWith("/.well-known/oauth-");
const noStore = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
function error(code = "invalid_request", status = 400) {
  return Response.json({ error: code }, { status, headers: noStore });
}
function issuer() {
  const url = new URL(process.env.OQ_PUBLIC_ORIGIN!);
  if (
    url.origin !== process.env.OQ_PUBLIC_ORIGIN ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
  )
    fail(400);
  return url.origin;
}
function permittedRedirect(value: string) {
  const url = new URL(value);
  if (url.hash || url.username || url.password || url.href !== value)
    return false;
  if (
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    return (
      !url.search && /^\/callback(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname)
    );
  return (
    url.protocol === "https:" &&
    (value === "https://chatgpt.com/connector_platform_oauth_redirect" ||
      (process.env.OQ_MCP_REDIRECT_URIS ?? "").split(" ").includes(value))
  );
}
function single(params: URLSearchParams) {
  for (const key of params.keys())
    if (params.getAll(key).length !== 1) fail(400);
  return Object.fromEntries(params);
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function validate(db: DB, query: string) {
  const q = single(new URLSearchParams(query));
  if (
    !uuid.test(q.client_id) ||
    q.response_type !== "code" ||
    q.code_challenge_method !== "S256" ||
    !/^[a-zA-Z0-9_-]{43}$/.test(q.code_challenge) ||
    q.resource !== issuer() + "/mcp" ||
    (q.scope && q.scope !== "openquiz") ||
    !permittedRedirect(q.redirect_uri)
  )
    fail(400, "Invalid connector request");
  const name = await db.fetchval(
    "SELECT name FROM mcp_client WHERE id=$1 AND $2=ANY(redirects)",
    q.client_id,
    q.redirect_uri,
  );
  if (!name) fail(400, "Unrecognized connector");
  return { ...q, name } as Record<string, string>;
}
export const approvalPath = {
  "/api/v1/me/mcp-approval": {
    post: endpoint(
      "approve_connector",
      "Approve a single role for a registered MCP client",
      {
        query: { type: "string", maxLength: 8192 },
        validHours: { type: "integer", minimum: 1, maximum: 720 },
      },
    ),
  },
};
export async function approveConnector(c: Context) {
  if (c.a.agent || !["teacher", "admin"].includes(c.a.role)) fail(403);
  const q = await validate(c.db, c.cmd.query);
  const redirect = new URL(q.redirect_uri);
  const grant = await approve_agent(
    {
      agentName: q.name + " (" + redirect.hostname + ")",
      validHours: c.cmd.validHours,
    },
    c.a,
  );
  await c.db.execute(
    "UPDATE credential SET mcp_resource=$1 WHERE id=$2",
    q.resource,
    grant.id,
  );
  const code = randomToken();
  await c.db.execute("DELETE FROM mcp_code WHERE expires_at<=now()");
  await c.db.execute(
    "INSERT INTO mcp_code(digest,client_id,credential_id,redirect_uri,challenge) VALUES($1,$2,$3,$4,$5)",
    digest(code),
    q.client_id,
    grant.id,
    q.redirect_uri,
    q.code_challenge,
  );
  redirect.searchParams.set("code", code);
  redirect.searchParams.set("iss", issuer());
  if (q.state) redirect.searchParams.set("state", q.state);
  return { redirect: redirect.href };
}
async function authorize(pool: Pool, query: string) {
  if (query.length > 8192) return error();
  const client = await pool.connect();
  try {
    const q = await validate(new DB(client), query);
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect an assistant · Open Quiz</title>
 <link rel="stylesheet" href="/tour/open-quiz-site.css"><link rel="stylesheet" href="/tour/style.css">
 <script type="module" src="/tour/authorize.js"></script></head>
 <body><header><div class="shell top"><img class="oq-logo" src="/tour/open-quiz-logo.svg" alt="Open Quiz" width="198" height="42"></div></header>
 <main class="shell"><section class="login panel padded stack"><h1>Connect an assistant</h1>
 <p>Requested by <strong>${String(q.name).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</strong></p>
 <p>Only approve a connection you started. The assistant supplied its name. Check the return address below.</p>
 <p id="destination" class="small muted"></p><div id="approval"></div><p role="alert" class="error" id="error"></p></section></main></body></html>`,
      {
        headers: {
          ...noStore,
          "content-type": "text/html; charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        },
      },
    );
  } finally {
    client.release();
  }
}
async function exchange(pool: Pool, params: URLSearchParams) {
  const q = single(params);
  if (
    !uuid.test(q.client_id) ||
    q.grant_type !== "authorization_code" ||
    !q.code ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(q.code_verifier) ||
    q.resource !== issuer() + "/mcp" ||
    !permittedRedirect(q.redirect_uri)
  )
    return error("invalid_grant");
  const key = randomToken();
  const result = await pool.query(
    `WITH exchanged AS (
 DELETE FROM mcp_code WHERE digest=$1 AND client_id=$2 AND redirect_uri=$3 AND challenge=$4 AND expires_at>now() RETURNING credential_id)
 UPDATE credential SET digest=$5 FROM exchanged WHERE id=exchanged.credential_id AND mcp_resource=$6 AND revoked_at IS NULL AND expires_at>now()
 RETURNING floor(extract(epoch from expires_at-now()))::int AS seconds`,
    [
      digest(q.code),
      q.client_id,
      q.redirect_uri,
      digest(q.code_verifier).toString("base64url"),
      digest(key),
      q.resource,
    ],
  );
  if (!result.rowCount) return error("invalid_grant");
  return Response.json(
    {
      access_token: key,
      token_type: "Bearer",
      scope: "openquiz",
      expires_in: result.rows[0].seconds,
    },
    { headers: noStore },
  );
}
async function register(pool: Pool, body: string, ip: string) {
  const p = JSON.parse(body);
  if (
    !Array.isArray(p.redirect_uris) ||
    !p.redirect_uris.length ||
    p.redirect_uris.length > 10 ||
    !p.redirect_uris.every(
      (v: unknown) =>
        typeof v === "string" && v.length < 1000 && permittedRedirect(v),
    )
  )
    return error("invalid_redirect_uri");
  if (p.token_endpoint_auth_method && p.token_endpoint_auth_method !== "none")
    return error("invalid_client_metadata");
  const name =
    typeof p.client_name === "string"
      ? p.client_name.trim().slice(0, 60)
      : "Assistant";
  if (!name || /[\p{Cc}\p{Cf}]/u.test(name))
    return error("invalid_client_metadata");
  const limit = await pool.query(
    `INSERT INTO login_throttle(network_hash,attempts,expires_at) VALUES($1,1,now()+interval '1 hour')
 ON CONFLICT(network_hash) DO UPDATE SET attempts=CASE WHEN login_throttle.expires_at<=now() THEN 1 ELSE login_throttle.attempts+1 END,
 expires_at=CASE WHEN login_throttle.expires_at<=now() THEN excluded.expires_at ELSE login_throttle.expires_at END RETURNING attempts`,
    [digest("register:" + ip)],
  );
  if (limit.rows[0].attempts > 60) return error("slow_down", 429);
  const client = await pool.query(
    "INSERT INTO mcp_client(name,redirects) VALUES($1,$2) RETURNING id",
    [name, p.redirect_uris],
  );
  return Response.json(
    {
      client_id: client.rows[0].id,
      client_name: name,
      redirect_uris: p.redirect_uris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    { status: 201, headers: noStore },
  );
}
type Internal = (url: URL, options: RequestInit) => Promise<Response>;
export async function connector(
  req: Request,
  pool: Pool,
  ip: string,
  internal: Internal,
) {
  if (!process.env.OQ_PUBLIC_ORIGIN) return error("unavailable", 404);
  try {
    const base = issuer(),
      resource = base + "/mcp",
      url = new URL(req.url),
      path = url.pathname;
    if ((req.headers.get("host") ?? url.host) !== new URL(base).host)
      return error("invalid_host", 403);
    if (req.method === "GET") {
      if (path === discovery || path === discovery + "/mcp")
        return Response.json({
          resource,
          authorization_servers: [base],
          scopes_supported: ["openquiz"],
          bearer_methods_supported: ["header"],
        });
      if (path === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: base,
          authorization_endpoint: base + start,
          registration_endpoint: base + "/oauth/register",
          token_endpoint: base + "/oauth/token",
          token_endpoint_auth_methods_supported: ["none"],
          grant_types_supported: ["authorization_code"],
          response_types_supported: ["code"],
          scopes_supported: ["openquiz"],
          code_challenge_methods_supported: ["S256"],
          authorization_response_iss_parameter_supported: true,
        });
      if (path === start) return await authorize(pool, url.search);
    }
    if (req.headers.has("origin") && req.headers.get("origin") !== base)
      return error("invalid_origin", 403);
    if (path === "/mcp") {
      const unauthorized = () =>
        new Response(null, {
          status: 401,
          headers: {
            ...noStore,
            "WWW-Authenticate":
              'Bearer resource_metadata="' + base + discovery + '/mcp"',
          },
        });
      const token = /^Bearer ([\w-]{43})$/i.exec(
        req.headers.get("authorization") ?? "",
      )?.[1];
      if (!token) return unauthorized();
      if (req.method !== "POST")
        return new Response(null, { status: 405, headers: { Allow: "POST" } });

      const server = await connect(base, token, internal).catch(() => null);
      if (!server) return unauthorized();
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: 24 * 1024 * 1024,
      });
      try {
        await server.connect(transport);
        const response = await transport.handleRequest(req);
        response.headers.set("Cache-Control", "private, no-store");
        return response;
      } finally {
        await server.close();
      }
    }
    if (req.method !== "POST") return error("not_found", 404);
    if (Number(req.headers.get("content-length")) > 16384)
      return error("too_large", 413);
    const reader = req.body?.getReader();
    if (!reader) return error();
    let length = 0;
    const pieces: Uint8Array[] = [];
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 16384) {
        await reader.cancel();
        return error("too_large", 413);
      }
      pieces.push(part.value);
    }
    const text = Buffer.concat(pieces).toString("utf8");
    const type = req.headers.get("content-type")?.split(";")[0].trim();
    if (path === "/oauth/register" && type === "application/json")
      return await register(pool, text, ip);
    if (path === "/oauth/token" && type === "application/x-www-form-urlencoded")
      return await exchange(pool, new URLSearchParams(text));
    return error("not_found", 404);
  } catch {
    return error();
  }
}
