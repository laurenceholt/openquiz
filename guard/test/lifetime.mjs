// Optional slow check using real time and a loopback test destination.
import assert from "node:assert/strict";
import { launch } from "../lab/run.mjs";

const { context, page, other, url } = await launch();
try {
  const start = page.getByRole("button", { name: "Start focus" });
  const end = page.getByRole("button", { name: "End focus" });
  await page.getByLabel("Focus duration").selectOption("1");
  await start.click();
  await end.waitFor();
  const live = await context.serviceWorkers()[0].evaluate(async () => ({
    focus: (await chrome.storage.session.get("focus")).focus,
    alarm: await chrome.alarms.get("finish"),
  }));
  assert(live.focus.end - Date.now() > 45000);
  assert.equal(live.alarm.scheduledTime, live.focus.end);
  await start.waitFor({ timeout: 75000 });
  await page.goto(other + "/search");
  await page.getByText("Test page").waitFor();
  console.log("One-minute expiry released the quiz tab.");
  await page.goto(url);
  await start.click();
  await end.waitFor();
  await assert.rejects(page.goto(other + "/blocked"), /ERR_BLOCKED_BY_CLIENT/);
  console.log("Blocked a direct navigation away from the protected quiz.");
} finally {
  await context.close();
}
