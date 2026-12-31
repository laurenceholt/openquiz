import { ClientError, check, valid } from "./db.mjs";
import { session, identity, join, leave } from "./devices.mjs";
import { route } from "./routes.mjs";

export async function handle(req, pool) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Netlify-CDN-Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  const url = new URL(req.url),
    method = req.method;
  let db;
  try {
    check(url.pathname.startsWith("/api/v1/"));
    const origin = req.headers.get("origin");
    check((!origin || origin === url.origin) && req.headers.get("x-openquizme") === "1", 403);
    check(["GET", "POST", "DELETE", "PUT", "PATCH"].includes(method), 405);
    let body = {};
    if (method !== "GET") {
      check(origin === url.origin, 403);
      check(Number(req.headers.get("content-length")) <= 16384, 413);
      const text = await req.text();
      check(text.length <= 16384, 413);
      if (text) {
        check(req.headers.get("content-type")?.split(";")[0] === "application/json", 415);
        try {
          body = JSON.parse(text);
        } catch {
          valid(false);
        }
        valid(body && typeof body === "object" && !Array.isArray(body));
      }
    }
    db = await pool.connect();
    await db.query("BEGIN");
    let data;
    if (url.pathname.startsWith("/api/v1/demo/")) {
      check(method === "POST" && !req.headers.has("authorization"), 403);
      switch (url.pathname.slice("/api/v1/demo/".length)) {
        case "session":
          data = await session(db, req, headers);
          break;
        case "fresh":
          data = await session(db, req, headers, true);
          break;
        case "join":
          data = await join(db, headers, body);
          break;
        case "leave":
          data = await leave(db, req, headers);
          break;
        default:
          check(false);
      }
    } else {
      const actor = await identity(db, req);
      data = await route(db, actor, url, method, body, req.headers.get("idempotency-key"));
    }
    await db.query("COMMIT");
    return Response.json(data, { headers });
  } catch (error) {
    if (db) await db.query("ROLLBACK").catch(() => {});
    headers.delete("Set-Cookie");
    const known = error instanceof ClientError;
    if (!known) console.error("School request failed", error.code || error.name);
    return Response.json(
      { detail: known ? error.message : "Unable to reach the school. Please try again." },
      { headers, status: known ? error.status : 503 },
    );
  } finally {
    db?.release();
  }
}
