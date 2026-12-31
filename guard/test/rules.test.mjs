import assert from "node:assert/strict";
import test from "node:test";
import { schoolMatches } from "../origins.mjs";
import { readFile } from "node:fs/promises";
import { quizRules, duration } from "../dist/extension/rules.js";
test("Only the quiz tab and top-level HTTP requests are in scope", () => {
  const [block, allow] = quizRules(
    37,
    "https://quiz.example/#student/test/class/practice/demo",
  );
  for (const rule of [block, allow]) {
    assert.deepEqual(rule.condition.tabIds, [37]);
    assert.deepEqual(rule.condition.resourceTypes, ["main_frame"]);
  }
  assert.equal(block.action.type, "block");
  assert.equal(allow.action.type, "allow");
  assert(allow.priority > block.priority);
  assert.equal(allow.condition.urlFilter, "|https://quiz.example/");
  assert.equal(
    quizRules(37, "http://127.0.0.1:6886/_open-quiz-focus/")[1].condition
      .urlFilter,
    "|http://127.0.0.1:6886/",
  );
  assert.throws(() => quizRules(-1, "https://example.org/"));
  assert.throws(() => quizRules(1, "file:///"));
});
test("Only bounded session durations accepted", () => {
  for (const minutes of [1, 5, 15, 30])
    assert.equal(duration(minutes), minutes * 60000);
  for (const value of [Infinity, "30", 31, null, -1, 0])
    assert.throws(() => duration(value));
});
test("No site-wide browsing permission, and lab has separate origins", async () => {
  for (const name of ["extension", "lab"]) {
    const manifest = JSON.parse(
      await readFile("dist/" + name + "/manifest.json"),
    );
    assert.deepEqual(manifest.permissions, [
      "declarativeNetRequest",
      "alarms",
      "storage",
    ]);
    assert(!manifest.host_permissions);
    assert.deepEqual(
      manifest.content_scripts[0].matches,
      name === "lab"
        ? ["http://127.0.0.1/_open-quiz-focus/*"]
        : schoolMatches(process.env.OQ_FOCUS_ORIGINS),
    );
  }
});

test("The extension defaults to example hosts and only accepts exact HTTPS origins", () => {
  assert.deepEqual(schoolMatches(), [
    "https://quiz.example/*",
    "https://demo.quiz.example/*",
    "https://school.example/*",
  ]);
  assert.deepEqual(schoolMatches("https://quiz.example, https://second.example"), [
    "https://quiz.example/*",
    "https://second.example/*",
  ]);
  for (const invalid of ["", "*", "https://*.example", "http://quiz.example",
    "https://quiz.example/path", "https://quiz.example:8443", "https://quiz.example?x"]) {
    assert.throws(() => schoolMatches(invalid));
  }
});
