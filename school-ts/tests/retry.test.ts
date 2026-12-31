import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { retryRequest } from "../../examples/tour/player.js";
import { apiResult } from "../../examples/tour/ui.js";

test("conflicts and validation errors reach the student without automatic retries", async () => {
  for (const status of [403, 404, 409, 422]) {
    const signal = new AbortController().signal;
    const message = { textContent: "" };
    const call = () =>
      apiResult(Response.json({ detail: "Fix this" }, { status }));
    await assert.rejects(retryRequest(signal, message, call), {
      status,
      message: "Fix this",
    });
    assert.equal(message.textContent, "");
  }
});

test("temporary failures back off, reconnect wakes the wait, leaving cancels it", async (t) => {
  const events = new EventTarget();
  Object.assign(globalThis, { window: events });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lifetime = new AbortController();
  const message = { textContent: "" };
  const failures = [408, 429, 502, 503, 504, 500, 503];
  let calls = 0;
  const pending = retryRequest(lifetime.signal, message, () =>
    apiResult(
      new Response("Gateway unavailable", { status: failures[calls++] }),
    ),
  );
  await setImmediate();
  assert.equal(message.textContent, "Not saved yet. We'll keep trying.");
  for (const delay of [1000, 2000, 4000, 8000, 15000]) {
    const count = calls;
    t.mock.timers.tick(delay - 1);
    await setImmediate();
    assert.equal(calls, count);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(calls, count + 1);
  }
  events.dispatchEvent(new Event("online"));
  await setImmediate();
  assert.equal(calls, 7);
  lifetime.abort();
  await assert.rejects(pending, { name: "AbortError" });
  events.dispatchEvent(new Event("online"));
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(calls, 7);
});
