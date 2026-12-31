import { test } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { handle } from "../src/server.ts";

test("pool saturation gives a short retry time without internal details", async () => {
  const pool = {
    connect: async () => {
      throw Error("timeout exceeded when trying to connect");
    },
  } as unknown as Pool;
  const reply = await handle(
    new Request("https://school.example.invalid/api/v1/auth/join", {
      method: "POST",
    }),
    pool,
  );
  assert.equal(reply.status, 503);
  assert(Number(reply.headers.get("Retry-After")) > 0);
  assert.match((await reply.json()).detail, /try again in a moment/i);
});
