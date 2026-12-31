// Run through tests.getting_in against a disposable school over loopback TLS.
import assert from "node:assert/strict";
import type { Page } from "playwright";

const pending = "Not saved yet. We'll keep trying.";

export async function offline(student: Page) {
  const device = student.context();
  const answer = student.getByLabel("Your answer");
  const submit = student.locator(".player button[type=submit]");
  const notice = student.getByText(pending, { exact: true });
  const saved = student.getByText("Draft saved", { exact: true });
  const drafts = "**/drafts/*";
  const attempts: number[] = [];
  student.on("request", (r) => {
    if (r.url().includes("/drafts/")) attempts.push(Date.now());
  });

  await device.setOffline(true);
  await answer.fill("Pa");
  await notice.waitFor({ timeout: 3000 });
  await answer.fill("Par");
  await student.waitForTimeout(30_000);
  assert(attempts.length >= 3 && attempts.length <= 8, "bounded retries");
  assert(attempts[2] - attempts[1] > attempts[1] - attempts[0]);
  assert(await notice.isVisible());
  await device.setOffline(false);
  await saved.waitFor();
  await student.reload();
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "Par");

  // A committed write can lose its reply. Do not mistake our own draft
  // for a conflicting edit, or make the next edit with a stale version.
  await student.route(
    drafts,
    async (route) => {
      assert.equal((await route.fetch()).status(), 200);
      await route.abort();
    },
    { times: 1 },
  );
  await answer.fill("Pari");
  await notice.waitFor();
  await answer.fill("Paris");
  await saved.waitFor();
  await student.reload();
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "Paris");

  // Another device wins a genuine version race while our request is lost.
  await student.route(
    drafts,
    async (route) => {
      const edit = {
        ...route.request().postDataJSON(),
        answer: "Other device",
      };
      assert.equal((await route.fetch({ postData: edit })).status(), 200);
      await route.abort();
    },
    { times: 1 },
  );
  await answer.fill("Local edit");
  await student.getByText(/Your draft has changed on another device/).waitFor();
  const stopped = attempts.length;
  await answer.fill("Local edit continued");
  await student.waitForTimeout(1100);
  assert.equal(attempts.length, stopped);
  await student.reload();
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "Other device");
  await answer.fill("Paris");
  await saved.waitFor();

  const sent: object[] = [];
  student.on("request", (r) => {
    if (r.url().endsWith("/responses")) sent.push(r.postDataJSON());
  });
  // A draft request in backoff must not prevent sending the final answer.
  await device.setOffline(true);
  await answer.fill("PARIS");
  await notice.waitFor();
  const submitted = student.waitForRequest("**/responses", { timeout: 2500 });
  await submit.click();
  await submitted;
  await notice.waitFor();
  assert.equal(await answer.inputValue(), "PARIS");
  assert(await submit.isDisabled());
  await student
    .locator(".player")
    .evaluate((f: HTMLFormElement) => f.requestSubmit());
  // Drop the first successful response too. Only a replay of that same
  // submission returns 200 with the original attempt number.
  await student.route(
    "**/responses",
    async (route) => {
      assert.equal((await route.fetch()).status(), 201);
      await route.abort();
    },
    { times: 1 },
  );
  // Lose the final results lookup. A retry here must only reload results.
  await student.route(
    "**/practice/*",
    (route) => route.fulfill({ status: 503, body: "Unavailable" }),
    { times: 1 },
  );
  const replay = student.waitForResponse((r) => r.url().endsWith("/responses"));
  await device.setOffline(false);
  const confirmation = await replay;
  assert.equal(confirmation.status(), 200);
  assert.equal((await confirmation.json()).attemptNumber, 1);
  await student.getByText(/Answer saved. We'll keep trying/).waitFor();
  const confirmedCount = sent.length;
  await student.getByText(/1 of 1 correct/).waitFor();
  assert.equal(sent.length, confirmedCount);
  assert(sent.length >= 3);
  for (const body of sent) assert.deepEqual(body, sent[0]);
  await device.close();
  console.log(
    "30 seconds offline, lost replies, competing drafts and one recorded answer passed.",
  );
}
