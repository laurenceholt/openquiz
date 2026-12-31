// Exercise the packaged production extension and built student player together.
// Every HTTP request is fulfilled from local files or synthetic class fixtures.
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { extname } from "node:path";
import assert from "node:assert/strict";
import { classroom, taskId } from "../../tests/brand-fixtures.mjs";
const root = new URL("../../school-ts/public/", import.meta.url);
const folder = fileURLToPath(new URL("../dist/extension", import.meta.url));
const policy = (await readFile(new URL("_headers", root), "utf8")).match(
  /^\s*Content-Security-Policy:\s*(.+)$/im,
)[1];
const origins = [
  "https://quiz.example",
  "https://demo.quiz.example",
  "https://school.example",
];
const types = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".html": "text/html",
};
const context = await chromium.launchPersistentContext("", {
  headless: true,
  channel: "chromium",

  args: ["--disable-extensions-except=" + folder, "--load-extension=" + folder],
});
try {
  const page = context.pages()[0];
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 220));
  });
  page.setDefaultTimeout(50000);
  const action = (name) => page.getByRole("button", { name, exact: true });
  const fixtures = origins.map((_, i) =>
    classroom({ assessment: i === 1, timed: false }),
  );
  await context.route("**/*", async (route) => {
    const req = route.request(),
      { origin, pathname } = new URL(req.url());
    try {
      const i = origins.indexOf(origin);
      assert(i >= 0);
      if (pathname.startsWith("/api/v1/"))
        return await route.fulfill({
          json: await fixtures[i].respond(req, pathname),
        });
      const path = pathname === "/" ? "index.html" : pathname.slice(1);
      assert.match(
        path,
        /^(?:index\.html|focus\.(?:html|css|js)|tour\/[a-zA-Z0-9._-]+|favicon\.ico)$/,
      );
      return await route.fulfill({
        body: await readFile(new URL(path, root)),
        contentType: types[extname(path)],
        headers: { "Content-Security-Policy": policy },
      });
    } catch (error) {
      errors.push(error.message);
      await route.abort().catch(() => {});
    }
  });
  for (const [i, origin] of origins.entries()) {
    await page.setViewportSize(
      i === 1 ? { width: 390, height: 844 } : { width: 1120, height: 860 },
    );
    await page.goto(origin + "/#join=B2C3D4E5&assignment=" + taskId);
    const pin = page.locator("input[name=pin]");
    await pin.waitFor();
    assert.equal(await action("Start focus").count(), 0);
    await pin.fill("123456");
    await action("Open quiz").click();
    await page.locator("form.player").waitFor();
    assert.equal(
      new URL(page.url()).hash,
      "#student/student/math/practice/" + taskId,
    );
    await action("Start focus").click();
    await action("End focus")
      .waitFor()
      .catch(async (e) => {
        console.error(
          errors,
          await page.locator("#open-quiz-focus aside").innerText(),
        );
        throw e;
      });
    const activeStyle = await page
      .locator("#open-quiz-focus aside")
      .evaluate((node) => getComputedStyle(node).backgroundColor);
    assert.equal(activeStyle, "rgb(74, 13, 47)");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.OQ_FOCUS_SHOTS)
      await page.screenshot({
        path: "dist/player-" + i + ".png",
        fullPage: true,
      });
    await page.locator("form.player .oq-answer").first().click();
    await page.locator("form.player [type=submit]").click();
    if (i !== 1) await action("Continue").click();
    await page
      .locator(".qprogress")
      .filter({ hasText: "Question 2 of 4" })
      .waitFor();
    assert.equal(await action("End focus").count(), 1);
    const back = page.locator(".narrow a.back").first();
    if (i === 1) {
      // The compact layout exposes this link on keyboard focus.
      await back.focus();
      await back.press("Enter");
    } else {
      await back.click();
    }
    await page.locator("a.practiceCard").first().waitFor();
    assert.equal(await action("Start focus").count(), 0);
    assert.equal(await action("End focus").count(), 0);
    console.log("Local fixture passed for " + origin);
  }
  await page.goto(origins[2] + "/focus.html");
  await action("Start focus").click();
  await action("End focus").waitFor();
  await page.getByText("Open a pretend search").click();
  await page.getByText(/links blocked 1/).waitFor();
  assert.equal(context.pages().length, 1);
  await page.locator('input[value="4"]').check();
  await action("Finish quiz").click();
  await page.getByText(/1 out of 1/).waitFor();
  assert.equal(await action("End focus").count(), 0);
  console.log("Branded standalone focus lab passed under the school CSP.");
  assert.deepEqual(errors, []);
} finally {
  await context.close();
}
