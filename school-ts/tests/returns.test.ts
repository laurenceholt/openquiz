import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../src/returns.ts";

function observation(action: string, ms: number) {
  return {
    sessionId: "login",
    assignmentId: "hw",
    itemId: "A",
    action: "ui." + action,
    at: new Date(ms),
    submittedAt: action === "answer_sent" ? new Date(100000 + ms) : null,
  };
}
const hidden = observation("tab_hidden", 100);
const returned = observation("tab_returned", 1100);
const edit = observation("answer_started", 11100);
const send = observation("answer_sent", 61100);
const full = [hidden, returned, edit, send];
test("one row per question, including retries and repeat visits", () => {
  const result = summarize([
    ...full,
    ...full,
    ...full.map((e) => ({ ...e, itemId: "B" })),
  ]);
  assert.equal(result.matchedCount, 2);
  assert.equal(result.returnsObserved, 3);
  assert.equal(result.data[0].awayMs, 1000);
  assert.equal(result.data[0].editMs, 10000);
  assert.equal(result.data[0].submitMs, 60000);
  assert.equal(result.data[0].editKind, "entry");
  assert.equal(
    summarize([hidden, returned, observation("answer_selected", 1600), send])
      .data[0].editKind,
    "selection",
  );
});
test("do not join across sessions, questions, assignments or a fresh view", () => {
  for (const change of [
    { sessionId: "other" },
    { assignmentId: "another" },
    { itemId: "B" },
  ]) {
    assert.equal(
      summarize([hidden, returned, { ...edit, ...change }, send]).matchedCount,
      0,
    );
  }
  for (const action of [
    "page_leave",
    "question_view",
    "tab_hidden",
    "tab_returned",
  ]) {
    assert.equal(
      summarize([hidden, returned, observation(action, 1300), edit, send])
        .matchedCount,
      0,
    );
  }
});
test("exclude missing links, unconfirmed submissions and slow responses", () => {
  for (const seq of [
    [hidden, returned, send],
    [returned, edit, send],
    [hidden, edit, send],
    [hidden, returned, edit, { ...send, submittedAt: null }],
    [hidden, returned, observation("answer_started", 11101), send],
    [hidden, returned, edit, observation("answer_sent", 61101)],
    [hidden, returned, observation("answer_edited", 1300), send],
  ])
    assert.equal(summarize(seq).matchedCount, 0);
});
