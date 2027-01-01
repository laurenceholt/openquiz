// Docker only. The ordinary Node server and hosted adapter have no setup page.
import { timingSafeEqual } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { DB, digest, randomToken } from "./core.ts";
import { createSchool, SchoolInputError } from "./create_school.ts";

const codeFile = "/tmp/setup-code";
const exists = "SELECT EXISTS (SELECT FROM organization) AS present";
const assets = new Map([
  ["/", ["setup.html", "text/html"]],
  ["/setup.css", ["setup.css", "text/css"]],
  ["/setup.js", ["setup.js", "text/javascript"]],
]);

export async function firstRun(pool: Pool, origin: URL) {
  if ((await pool.query(exists)).rows[0].present) return;
  let code = randomToken();
  await writeFile(codeFile, code + "\n", { mode: 0o400, flag: "wx" });
  console.log(
    "Create the first administrator in your browser. See docs/self-hosting.md.",
  );
  return async (req: IncomingMessage, res: ServerResponse) => {
    if (!code) return false;
    const path = req.url?.split("?")[0] ?? "";
    if (req.method === "GET" && path.startsWith("/tour/")) return false;
    const send = (status: number, body = "", type = "text/plain") => {
      res.writeHead(status, {
        "Content-Type": type + "; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      });
      res.end(body);
      return true;
    };
    const asset = assets.get(path);
    if (asset && req.method === "GET") {
      const url = new URL("../docker/" + asset[0], import.meta.url);
      return send(200, await readFile(url, "utf8"), asset[1]);
    }
    if (path !== "/setup" || req.method !== "POST") return send(404);
    if (
      req.headers.origin !== origin.origin ||
      req.headers.host !== origin.host ||
      req.headers["content-type"] !== "application/json" ||
      (req.headers["sec-fetch-site"] &&
        req.headers["sec-fetch-site"] !== "same-origin")
    ) {
      return send(403);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8192) return send(413);
      chunks.push(chunk);
    }
    let data;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(400);
    }
    if (
      !code ||
      typeof data?.code !== "string" ||
      !timingSafeEqual(digest(data.code), digest(code))
    )
      return send(403);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize form submissions, including simultaneous requests from two tabs.
      await client.query("LOCK TABLE organization IN SHARE ROW EXCLUSIVE MODE");
      if ((await client.query(exists)).rows[0].present) {
        await client.query("ROLLBACK");
        return send(409);
      }
      await createSchool(new DB(client), data);
      await client.query("COMMIT");
      code = "";
      await unlink(codeFile).catch(() => {});
      return send(201);
    } catch (err) {
      await client.query("ROLLBACK");
      return send(err instanceof SchoolInputError ? 422 : 500);
    } finally {
      client.release();
    }
  };
}
