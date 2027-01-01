import { readFile } from "node:fs/promises";
import { database } from "../src/core.ts";
import { listen } from "../src/local.ts";
import { firstRun } from "../src/first_run.ts";

async function start() {
  const origin = new URL(process.env.OQ_PUBLIC_ORIGIN);
  if (
    origin.origin !== process.env.OQ_PUBLIC_ORIGIN ||
    !(
      origin.protocol === "https:" ||
      (origin.protocol === "http:" && origin.hostname === "127.0.0.1")
    )
  ) {
    throw Error();
  }
  const password = await readFile("/app/key", "utf8");
  if (!/^[0-9a-f]{64}$/.test(password)) throw Error();
  const pool = database(`postgresql://oq_web:${password}@postgres/openquiz`);
  listen(pool, 8766, true, await firstRun(pool, origin));
}
start().catch(() => {
  console.error("Check the private database connection and OQ_PUBLIC_ORIGIN.");
  process.exitCode = 1;
});
