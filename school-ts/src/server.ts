import {
  connector,
  connectorPath,
  approveConnector,
  approvalPath,
} from "./mcp.ts";
import { browserPaths, schoolBrowser, resume } from "./browser.ts";
import { accommodationPaths, deliveryPath } from "./accommodations.ts";
import { correctionPaths } from "./corrections.ts";
import { commentPaths, writeComment } from "./comments.ts";
import { stateMath, stateMathPaths } from "./state_math.ts";
import { archivePaths, archive } from "./archive.ts";
import { adminPaths, administrators } from "./administrators.ts";
import { cardRequestPaths, printPaths, staffRequestPaths } from "./printing.ts";
import { onboardingPaths, pastePaths } from "./onboarding.ts";
import { finishPath } from "./practice.ts";
import { returnPaths, returnActivity } from "./returns.ts";
import { idsOnly, requireSafeOperation } from "./privacy.ts";
import { record, readEvents, eventPaths, inputPath } from "./activity.ts";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  type Context,
  authenticate,
  DB,
  fail,
  teaching,
  missing,
} from "./core.ts";
import { parameters, body } from "./validate.ts";
import { routes } from "./routes.ts";
import { bankPaths, bankPicker, external } from "./external.ts";
import { check, preview } from "./math/index.ts";
import { integrations } from "./integrations/index.ts";
import { records, recordPaths, recordRequestPaths } from "./records.ts";
import { detail } from "./assignments.ts";
import full from "../../docs/openapi.json" with { type: "json" };
import teacher from "../../docs/agent-openapi.json" with { type: "json" };
import admin from "../../docs/admin-agent-openapi.json" with { type: "json" };

const prefix = "/api/v1/";
const withBank = (spec: any) =>
  process.env.OQ_BANK_DATABASE_URL
    ? { ...spec, paths: { ...spec.paths, ...bankPaths } }
    : spec;
const descriptions = new Map<string, any>([
  [
    "openapi.json",
    withBank({
      ...full,
      paths: {
        ...full.paths,
        ...browserPaths,
        ...finishPath,
        ...accommodationPaths,
        [deliveryPath]: {
          ...full.paths[deliveryPath],
          ...accommodationPaths[deliveryPath],
        },
        ...approvalPath,
        ...onboardingPaths,
        ...printPaths,
        ...adminPaths,
        ...archivePaths,
        ...stateMathPaths,
        ...commentPaths,
        ...recordPaths,
        ...inputPath,
        ...eventPaths,
        ...correctionPaths,
        ...returnPaths,
      },
    }),
  ],
  [
    "agent-openapi.json",
    withBank({
      ...teacher,
      paths: {
        ...teacher.paths,
        ...accommodationPaths,
        [deliveryPath]: {
          ...teacher.paths[deliveryPath],
          ...accommodationPaths[deliveryPath],
        },
        ...cardRequestPaths,
        ...correctionPaths,
        ...returnPaths,
      },
    }),
  ],
  [
    "admin-agent-openapi.json",
    {
      ...admin,
      paths: {
        ...admin.paths,
        ...archivePaths,
        ...stateMathPaths,
        ...staffRequestPaths,
        ...recordRequestPaths,
        ...pastePaths,
        ...eventPaths,
      },
    },
  ],
]);
const operations = Object.entries<any>(
  descriptions.get("openapi.json").paths,
).flatMap(([pattern, verbs]) =>
  Object.entries<any>(verbs).map(([method, spec]) => ({
    method: method.toUpperCase(),
    spec,
    pattern: new RegExp(
      "^" + pattern.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)") + "$",
    ),
  })),
);
const eventSpec = operations.find(
  (r) => r.spec.operationId === "response_grid",
)!;
operations.push({
  method: "GET",
  spec: { ...eventSpec.spec, operationId: "grid_events" },
  pattern: new RegExp(eventSpec.pattern.source.replace("grid$", "events$")),
});
async function events(c: Context, pool: Pool) {
  await teaching(c.a);
  const { classId, assignmentId } = c.p;
  await detail(c.a, classId, assignmentId);
  const client = await pool.connect();
  const encoder = new TextEncoder();
  let close: () => void;
  const stream = new ReadableStream({
    async start(ctrl) {
      let done = false;
      const interval = setInterval(
        () => ctrl.enqueue(encoder.encode(": keep-alive\n\n")),
        25000,
      );
      const limit = setTimeout(() => close(), 52000);
      close = () => {
        if (done) return;
        done = true;
        clearInterval(interval);
        clearTimeout(limit);
        client.release(true);
        ctrl.close();
      };
      client.on("error", close);
      c.req.signal.addEventListener("abort", close, { once: true });
      client.on("notification", async (message) => {
        if (message.payload !== assignmentId || done) return;
        try {
          const allowed = await new DB(client).fetchval(
            "SELECT 1 FROM credential c JOIN person p ON p.id=c.person_id AND p.active JOIN organization_person_role m ON m.person_id=p.id AND m.active AND m.class_id=$2 WHERE c.id=$1 AND c.revoked_at IS NULL AND c.expires_at>now()",
            c.a.credential,
            classId,
          );
          if (!allowed) return close();
          if (!done)
            ctrl.enqueue(encoder.encode("event: change\ndata: change\n\n"));
        } catch {
          close();
        }
      });
      try {
        await client.query("LISTEN oq_grid");
        if (!done)
          ctrl.enqueue(encoder.encode("event: ready\ndata: ready\n\n"));
      } catch {
        close();
      }
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "X-Accel-Buffering": "no" },
  });
}
async function readBody(req: Request, path: string) {
  const max =
    (path.startsWith(prefix + "admin/imports/") ||
    /\/(standards\/case|collections)\/import$/.test(path)
      ? 24 * 1024
      : path.startsWith(prefix + "auth/") || path.startsWith(prefix + "lti/")
        ? 128
        : 2048) * 1024;
  if (Number(req.headers.get("content-length")) > max)
    fail(413, "Request too large.");
  if (!req.body || !["POST", "PATCH", "PUT"].includes(req.method)) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  while (true) {
    const r = await reader.read();
    if (r.done) break;
    size += r.value.length;
    if (size > max) {
      await reader.cancel();
      fail(413, "Request too large.");
    }
    parts.push(r.value);
  }
  if (!size) return null;
  try {
    return JSON.parse(Buffer.concat(parts).toString());
  } catch {
    fail(422);
  }
}
// Bound expensive in-process work independently of the database pool.
let signingIn = 0;
function busy(): never {
  return fail(503, "Please try again in a moment.");
}
async function acquire(pool: Pool) {
  try {
    return await pool.connect();
  } catch (err: any) {
    if (
      /timeout|too many clients|connection slots/i.test(err.message) ||
      ["53300", "57P03"].includes(err.code)
    )
      busy();
    throw err;
  }
}
export async function handle(
  req: Request,
  pool: Pool,
  ip = "local",
  resource: string | null = null,
): Promise<Response> {
  if (connectorPath(new URL(req.url).pathname)) {
    return connector(req, pool, ip, async (url, init) => {
      if (
        url.origin !== process.env.OQ_PUBLIC_ORIGIN ||
        !url.pathname.startsWith(prefix)
      )
        fail(400);
      return handle(new Request(url, init), pool, ip, url.origin + "/mcp");
    });
  }
  const id = randomUUID();
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Request-ID": id,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  let client: PoolClient | undefined;
  let restricted = false;
  const url = new URL(req.url),
    path = url.pathname;
  try {
    if (
      req.method === "GET" &&
      path.startsWith(prefix) &&
      descriptions.has(path.slice(prefix.length))
    )
      return Response.json(descriptions.get(path.slice(prefix.length)), {
        headers,
      });
    const method = operations.find(
      (x) => x.method === req.method && x.pattern.test(path),
    );
    if (!method) missing();
    const spec = method.spec,
      op = spec.operationId,
      paths = method.pattern.exec(path)!.groups ?? {};

    const browser = schoolBrowser(req, op);
    const restoring = op === "browser_session";
    if (restoring && !browser?.secret) return Response.json({}, { headers });
    client = await acquire(pool);
    const db = new DB(client);
    await db.execute("BEGIN");
    const a =
      spec.security?.length || restoring
        ? await authenticate(req, db, resource, browser?.secret)
        : null;
    if (
      a &&
      browser &&
      (a.agent || (!restoring && a.credential !== browser.id))
    )
      fail(401, "This page is no longer signed in.");
    restricted = !!a?.idsOnly;
    const status = spec.responses["201"]
      ? 201
      : Number(
          Object.keys(spec.responses).find((k) => k.startsWith("2")) || 200,
        );
    const c: Context = {
      a: a!,
      db,
      async outsideLoginTransaction(work) {
        if (
          a ||
          !["learner_login", "staff_login", "change_password"].includes(op)
        )
          fail(403);
        await db.execute("COMMIT");
        client!.release();
        client = undefined;
        if (signingIn >= 24) busy();
        signingIn++;
        let result;
        try {
          result = await work();
        } finally {
          signingIn--;
        }
        client = await acquire(pool);
        db.client = client;
        await db.execute("BEGIN");
        return result;
      },
      id,
      req,
      op,
      p: {},
      cmd: null,
      status,
      ip,
      browser,
    };
    const audit = async (outcome: number) => {
      if (!a || (op === "record_interactions" && outcome === 204)) return;
      const ref = (v: unknown) =>
        typeof v === "string" &&
        /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v)
          ? v
          : null;
      await db.execute(
        "INSERT INTO audit_event (request_id,school_id,credential_id,class_id,resource_id,action,outcome,assignment_id,item_id,signal_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        id,
        a.school,
        a.credential,
        ref(paths.classId),
        ref(a.resource),
        op,
        outcome,
        ref(paths.assignmentId) ?? (op === "assign" ? ref(a.resource) : null),
        ref(paths.itemId) ?? ref(c.cmd?.itemId),
        op === "session_signal" && outcome < 300 ? c.cmd.kind : null,
      );
    };
    await db.execute("SAVEPOINT operation");
    let data: any;
    try {
      if (a) {
        if (restricted) requireSafeOperation(op, url);
        if (a.role === "admin" && req.method !== "GET")
          await db.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,53147))",
            a.school,
          );
        if (paths.classId) {
          if (!/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(paths.classId))
            missing();
          await a.check_class(paths.classId);
          if (
            op !== "set_class_archive" &&
            (a.role === "student" || req.method !== "GET") &&
            (await db.fetchval(
              "SELECT archived_at FROM course_section WHERE id=$1 FOR SHARE",
              paths.classId,
            ))
          ) {
            if (a.role === "student") missing();
            fail(
              409,
              "This class is archived. Reopen it before making changes.",
            );
          }
        }
        if (
          a.bound_assignment &&
          ![
            "identity",
            "browser_session",
            "classes",
            "logout",
            "practice_list",
            "record_interactions",
          ].includes(op) &&
          paths.assignmentId !== a.bound_assignment
        )
          missing();
      }
      const input = ["lti_launch", "lti_login_post"].includes(op)
        ? null
        : await readBody(req, path);
      c.p = parameters(spec, req, paths);
      if (browser && op === "oidc_finish" && input && typeof input === "object")
        input.proof = browser.finishOidc();
      c.cmd = body(spec, input);
      if (restoring) data = await resume(c.a);
      else if (
        [
          "administrators",
          "invite_administrator",
          "remove_administrator",
        ].includes(op)
      )
        data = await administrators(c);
      else if (op === "archived_classes" || op === "set_class_archive")
        data = await archive(c);
      else if (op === "math_frameworks" || op === "install_math_framework")
        data = await stateMath(c);
      else if (op === "write_comment") data = await writeComment(c);
      else if (Object.hasOwn(recordPaths, path)) data = await records(c);
      else if (op === "approve_connector") data = await approveConnector(c);
      else if (op === "record_interactions") data = await record(c);
      else if (op === "return_activity") data = await returnActivity(c);
      else if (op === "user_events" || op === "agent_events")
        data = await readEvents(c);
      else if (op === "preview_math" || op === "check_math") {
        await teaching(c.a);
        data = op === "check_math" ? check(c.cmd) : preview(c.cmd);
      } else if (op === "grid_events") data = await events(c, pool);
      else if (op === "search_external_bank" || op === "preview_external_item")
        data = await external(c);
      else if (
        process.env.OQ_BANK_DATABASE_URL &&
        (op === "catalog" || op === "preview_item")
      )
        data = await bankPicker(c);
      else if (routes[op]) data = await routes[op](c);
      else data = await integrations(c);
      if (data === undefined && c.status !== 204)
        fail(501, "Operation unavailable");
      if (restricted) data = idsOnly(op, data);
      await audit(c.status);
    } catch (e: any) {
      // Late additions and roster imports take the same accommodation
      // snapshot as assignment creation, inside the database transaction.
      if (
        e.code === "23514" &&
        e.constraint === "assessment_registration_extra_minutes_check"
      )
        Object.assign(e, {
          status: 422,
          message:
            "A timed quiz would require over 1,440 extra minutes. Check the time limit and accommodation before retrying.",
        });
      if (e.status && e.status < 500) {
        if (
          a ||
          (!e.commit &&
            ![
              "learner_login",
              "staff_login",
              "change_password",
              "activate_staff",
            ].includes(op))
        )
          await db.execute("ROLLBACK TO SAVEPOINT operation");
        await audit(e.status);
        await db.execute("COMMIT");
      } else if (a) {
        // Roll back the write before committing the failure record.
        await db.execute("ROLLBACK TO SAVEPOINT operation");
        await audit(
          Number.isInteger(e.status) && e.status >= 500 && e.status < 600
            ? e.status
            : 500,
        );
        await db.execute("COMMIT");
      }
      throw e;
    }
    await db.execute("COMMIT");
    const result =
      data instanceof Response
        ? data
        : c.status === 204
          ? new Response(null, { status: 204 })
          : Response.json(data, { status: c.status });
    for (const [k, v] of Object.entries(headers)) result.headers.set(k, v);
    if (op === "logout") browser?.logout();
    for (const value of browser?.cookies ?? [])
      result.headers.append("Set-Cookie", value);
    return result;
  } catch (e: any) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    const status =
      Number.isInteger(e.status) && e.status >= 400 && e.status < 600
        ? e.status
        : 500;
    if (status === 500 && process.env.OQ_TEST === "1")
      console.error(req.method, path, e.stack);
    return Response.json(
      {
        detail:
          status === 503
            ? "Please try again in a moment."
            : status >= 500
              ? "Service unavailable"
              : restricted
                ? "Request unavailable for this ID-only agent."
                : e.message,
      },
      {
        headers: {
          ...headers,
          ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
          ...(status === 503 ? { "Retry-After": "2" } : {}),
          ...(status === 429 ? { "Retry-After": "60" } : {}),
        },
        status,
      },
    );
  } finally {
    client?.release();
  }
}
