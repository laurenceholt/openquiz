import http from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { connectorPath } from "./mcp.ts";
import { handle } from "./server.ts";
import { database } from "./core.ts";
import type { Pool } from "pg";
export function listen(
  pool: Pool,
  port = 8766,
  staticFiles = true,
  firstRun?: (
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ) => Promise<boolean>,
) {
  const server = http.createServer(async (request, response) => {
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    const headers = new Headers();
    for (const [k, value] of Object.entries(request.headers))
      if (value) headers.set(k, String(value));
    const withBody = !["GET", "HEAD"].includes(request.method!);
    try {
      if (firstRun && (await firstRun(request, response))) return;
      // Loopback development may use an ephemeral port. Never trust an
      // arbitrary Host as the public origin for cookie-authenticated writes.
      const host =
        request.headers.host?.match(/^(localhost|\[::1\])(?::\d+)?$/i)?.[1] ??
        "127.0.0.1";
      const url = new URL(
        "http://" + host + ":" + request.socket.localPort + request.url,
      );
      if (
        staticFiles &&
        !connectorPath(url.pathname) &&
        !url.pathname.startsWith("/api/")
      ) {
        const extra: Record<string, string> = {
          "/math-entry": "math-entry.html",
          "/math-entry.html": "math-entry.html",
          "/focus": "focus.html",
          "/focus.html": "focus.html",
          "/focus.js": "focus.js",
          "/focus.css": "focus.css",
          "/credits.txt": "credits.txt",
          "/robots.txt": "robots.txt",
        };
        const resource =
          extra[url.pathname] ||
          (url.pathname === "/"
            ? "index.html"
            : /^\/tour\/[a-zA-Z0-9_-]+\.(js|css|svg|ico|woff2|png|txt)$/.test(
                  url.pathname,
                )
              ? url.pathname.slice(6)
              : "");
        if (!resource || resource === "school.js") {
          response.writeHead(404);
          response.end();
          return;
        }
        const data = await readFile(
          new URL(
            "../public/" +
              (resource === "index.html" || extra[url.pathname]
                ? resource
                : "tour/" + resource),
            import.meta.url,
          ),
        );
        response.writeHead(200, {
          "cache-control": "private, no-store",
          "content-security-policy":
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
          "content-type":
            (
              {
                js: "text/javascript",
                css: "text/css",
                svg: "image/svg+xml",
                png: "image/png",
                woff2: "font/woff2",
                ico: "image/x-icon",
                txt: "text/plain",
              } as Record<string, string>
            )[resource.split(".").pop()!] || "text/html",
        });
        response.end(data);
        return;
      }
      const req = new Request(url, {
        method: request.method,
        headers,
        signal: controller.signal,
        ...(withBody
          ? { body: Readable.toWeb(request) as any, duplex: "half" }
          : {}),
      });
      const result = await handle(req, pool, request.socket.remoteAddress);
      const cookies = result.headers.getSetCookie();
      response.writeHead(result.status, {
        ...Object.fromEntries(result.headers.entries()),
        ...(cookies.length ? { "set-cookie": cookies } : {}),
      });
      if (result.body) Readable.fromWeb(result.body as any).pipe(response);
      else response.end();
    } catch {
      if (!response.headersSent) response.writeHead(404);
      response.end();
    }
  });
  server.listen(port, process.env.OQ_BIND || "127.0.0.1", () => {
    console.log((server.address() as any).port);
  });
  return server;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  listen(
    database(process.env.DATABASE_URL!),
    Number(process.env.PORT ?? 8766),
    process.env.OQ_API_ONLY !== "1",
  );
