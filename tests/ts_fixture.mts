// Test-only process entry point. Use the deployed listener and router unmodified.
// Provider requests go through the Python fixture over two private process pipes.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { database } from "../school-ts/src/core.ts";
import { listen } from "../school-ts/src/local.ts";

const config = process.env.OQ_TEST_ISSUER_FILE;
if (process.env.OQ_TEST !== "1" || !config || !process.env.DATABASE_URL)
  throw new Error("Test configuration required");
const server = listen(
  database(process.env.DATABASE_URL),
  0,
  process.env.OQ_API_ONLY !== "1",
);
server.on("listening", () => {
  const address = server.address();
  if (address && typeof address !== "string")
    process.env.OQ_PUBLIC_ORIGIN = "http://127.0.0.1:" + address.port;
});
const previous = new Set<string>();
server.prependListener("request", () => {
  const next = JSON.parse(readFileSync(config, "utf8"));
  for (const key of previous) delete process.env[key];
  previous.clear();
  for (const [k, v] of Object.entries(next)) {
    if (!/^OQ_(OIDC|LTI)_[A-Z_]+$/.test(k) || typeof v !== "string")
      throw new Error("Invalid fixture");
    process.env[k] = v;
    previous.add(k);
  }
});

let seq = 0;
const replies = new Map<number, (response: Response) => void>();
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, error, result } = JSON.parse(line);
  const send = replies.get(id);
  replies.delete(id);
  send?.(error ? new Response(null, { status: 500 }) : Response.json(result));
});
globalThis.fetch = async (uri, options = {}) => {
  if (
    typeof uri !== "string" ||
    new URL(uri).origin !== "https://accounts.example.school"
  )
    throw new Error("Test network disabled");
  const id = ++seq;
  return new Promise<Response>((resolve, reject) => {
    replies.set(id, resolve);
    options.signal?.addEventListener(
      "abort",
      () => {
        replies.delete(id);
        reject(new Error("Fixture timeout"));
      },
      { once: true },
    );
    process.stdout.write(
      JSON.stringify({
        id,
        url: uri,
        method: options.method ?? "GET",
        body: String(options.body ?? ""),
      }) + "\n",
    );
  });
};
