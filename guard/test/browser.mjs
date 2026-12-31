import assert from "node:assert/strict";
import { launch } from "../lab/run.mjs";
const { context, page, other } = await launch();
try {
  page.setDefaultTimeout(28000);
  context.setDefaultTimeout(30000);
  const start = page.getByRole("button", { name: "Start focus" });
  const end = page.getByRole("button", { name: "End focus" });
  await start.click();
  await end.waitFor();
  console.log("Started a session in Chrome for Testing.");
  if (process.env.OQ_FOCUS_SHOTS)
    await page.screenshot({ path: "dist/rig.png", fullPage: true });
  const worker = context.serviceWorkers()[0];
  const state = () =>
    worker.evaluate(async () => ({
      data: await chrome.storage.session.get(null),
      rules: await chrome.declarativeNetRequest.getSessionRules(),
    }));
  const active = await state();
  assert.equal(active.rules.length, 2);
  assert.deepEqual(Object.keys(active.data.focus).sort(), [
    "doc",
    "end",
    "links",
    "switches",
    "tabId",
    "windowId",
  ]);
  const search = page.getByText("Open a pretend search");
  await search.click();
  await page.getByText(/links blocked 1/).waitFor();
  assert.equal(context.pages().length, 1);
  await page.getByText("Switch to another tab").click();
  await page.getByText(/Tab returns 1/).waitFor();
  await page.waitForFunction(() => !document.hidden);
  assert.equal((await state()).data.focus.switches, 1);
  // Headless Chromium can leave both pages visible even when tab activation changes.
  // Check actual tab selection, then resume if Chrome dispatched a hidden event.
  const activeId = await worker.evaluate(async () => {
    const { focus } = await chrome.storage.session.get("focus");
    return (
      await chrome.tabs.query({ active: true, windowId: focus.windowId })
    )[0].id;
  });
  assert.equal(activeId, active.data.focus.tabId);
  if (await page.locator("#resume").isVisible())
    await page.locator("#resume").click();
  await page.getByText("Open the class formula sheet").click();
  await page.getByText(/Price per item =/).waitFor();
  await end.click();
  await start.waitFor();
  const empty = async () => {
    for (let i = 0; i < 80; i++) {
      const actual = await state();
      if (!actual.rules.length && !actual.data.focus) return;
      await new Promise((resolve) => setTimeout(resolve, 70));
    }
    throw new Error("Session not cleared.");
  };
  await empty();
  console.log("Returned from another tab and cleared rules on manual stop.");
  const next = context.waitForEvent("page");
  await search.click();
  const outside = await next;
  await outside.waitForURL(other + "/search");
  await outside.close();
  await page.bringToFront();
  await start.click();
  await end.waitFor();
  if (await page.locator("#resume").isVisible())
    await page.locator("#resume").click();
  await page.locator('input[value="4"]').check();
  await page.getByText("Finish quiz").click();
  await page.getByText(/1 out of 1/).waitFor();
  await empty();
  await page.getByText("Start over").click();
  await start.click();
  await end.waitFor();
  await page.evaluate(() => (location.hash = "#student/test"));
  await empty();
  assert.equal(await start.count(), 0);
  await page.evaluate(
    () => (location.hash = "#student/test/class/practice/next"),
  );
  await start.click();
  await end.waitFor();
  await page.close();
  await empty();
  console.log(
    "Passed extension start, limited data, outside link, same-window return, aid, manual end, release, completion, exit and close.",
  );
} finally {
  await context.close();
}
