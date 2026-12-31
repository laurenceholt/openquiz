/**
 * Run from the repository root. With Playwright and its Chromium shell installed,
 * use node school-ts/build.mjs followed by node tests/brand-smoke.mjs.
 * An optional final argument selects a private screenshot folder.
 * OPENQUIZME_HEADLESS_SHELL may point to a standalone chrome-headless-shell.
 *
 * Uses the optional Playwright dev tool with its own temporary Chromium profile
 * and installed headless shell. Every request is fulfilled locally or rejected.
 * No hosted site, external resources, database, personal browser or agent key.
 */
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, extname, resolve } from "node:path";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { classroom, taskId } from "./brand-fixtures.mjs";

const { chromium } = createRequire(
  new URL("../school-ts/package.json", import.meta.url),
)("playwright");
const { PNG } = createRequire(
  new URL("../school-ts/package.json", import.meta.url),
)("pngjs");
// Listen buttons are part of the tab order. Verify their focus rings on the
// way to the next answer instead of skipping them with programmatic focus.
async function nextAnswer(page) {
  for(let n=0;n<=12;n++) {
    await page.keyboard.press("Tab");
    const listen=page.locator("button.listen:focus");
    if(!await listen.count()) return;
    assert.ok(await listen.evaluate(el=>el.matches(":focus-visible") &&
      getComputedStyle(el).outlineStyle!=="none" && el.getAttribute("aria-label")?.startsWith("Listen to ")));
  }
  assert.fail("Too many Listen stops before the next answer");
}

const repo = fileURLToPath(new URL("../", import.meta.url));
assert.equal(
  createHash("sha256")
    .update(await readFile(join(repo, "examples/tour/open-quiz-logo.svg")))
    .digest("hex"),
  "ad1b32714ee8018e6a857427f79fbe8ae32013c5b6e3d4fefc864f54495aca53",
  "Copy the official logo, including its trademark, without modification",
);
const output = process.argv[2]
  ? resolve(process.argv[2])
  : await mkdtemp(join(tmpdir(), "oq-brand-report-"));
await mkdir(output, { recursive: true, mode: 0o700 });
const build = await mkdtemp(join(tmpdir(), "oq-brand-demo-"));
const local = "http://127.0.0.1:8766";
const paths = {
  demo: join(build, "dist"),
  school: resolve(repo, "school-ts/public"),
};
const issues = [],
  screens = [],
  pages = [];
const check = (ok, why) => {
  if (!ok) issues.push(why);
};
const type = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".html": "text/html",
};
const seen = new Set();
let browser;
async function preflight() {
  // demo/build.mjs replaces dist. Run the build in its own private temporary directory.
  for (const file of ["demo", "examples", "LICENSE", "NOTICE.md"])
    await cp(join(repo, file), join(build, file), { recursive: true });
  const p = spawnSync(process.execPath, ["demo/build.mjs"], {
    cwd: build,
    encoding: "utf8",
  });
  assert.equal(p.status, 0, p.stderr);
  const official = await readFile(
    join(repo, "examples/tour/open-quiz-logo.svg"),
  );
  for (const dir of Object.values(paths))
    assert.deepEqual(
      await readFile(join(dir, "tour/open-quiz-logo.svg")),
      official,
    );
  assert.ok(
    (await readFile(join(paths.school, "focus.html"), "utf8")).includes(
      official.toString().trim(),
    ),
  );
  const css = await readFile(join(repo, "examples/tour/style.css"), "utf8");
  const colors = [...new Set(css.match(/#[0-9a-f]{6,8}\b/gi) || [])];
  check(
    colors.every((hex) => /^#(?:4a0d2f[\da-f]{2}|34081f80)$/i.test(hex)),
    "Replace hard-coded colors in style.css " + colors.join(" "),
  );
}
async function newPage(area, width, options = {}) {
  const name = area + "-" + width + "-" + (options.label || "default");
  const root = paths[area];
  const headers = await readFile(join(root, "_headers"), "utf8");
  const policy = /^\s*Content-Security-Policy:\s*(.+)$/im.exec(headers)?.[1];
  assert.ok(policy, area + " CSP missing");
  check(
    !policy.includes("unsafe-eval") &&
      !policy.includes("script-src 'unsafe-inline'"),
    name + " unsafe script policy",
  );
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    reducedMotion: options.reduce ? "reduce" : "no-preference",
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  page.setDefaultTimeout(4300);
  const fixture = classroom(options);
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 260));
  });
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("response", (res) => {
    if (res.status() >= 400) errors.push(res.url() + " HTTP " + res.status());
  });
  pages.push({ name, errors });
  await page.route("**/*", async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== local)
        throw Error("Blocked nonlocal URL " + url.origin);
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      if (path.startsWith("/api/v1/") && area === "school")
        return await route.fulfill({ json: await fixture.respond(req, path) });
      assert.match(
        path,
        /^\/(?:index\.html|math-entry\.html|focus\.(?:html|css|js)|tour\/[a-zA-Z0-9._-]+|favicon\.ico)$/,
      );
      const data = await readFile(join(root, path));
      seen.add(area + path);
      return await route.fulfill({
        body: data,
        contentType: type[extname(path)] || "application/octet-stream",
        headers: {
          "Content-Security-Policy": policy,
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (e) {
      errors.push(e.message);
      await route.abort().catch(() => {});
    }
  });
  await page.addInitScript(() => {
    window.oqReport = {
      violations: [],
      counts: [],
      highFives: 0,
      revealed: false,
    };
    document.addEventListener("securitypolicyviolation", (e) =>
      window.oqReport.violations.push(e.violatedDirective + " " + e.blockedURI),
    );
    let hand = null;
    new MutationObserver(() => {
      const state = window.oqReport;
      const count = document.querySelector(".oq-countdown");
      if (count && count.textContent !== state.counts.at(-1)?.text)
        state.counts.push({
          text: count.textContent,
          src: count.querySelector("img")?.getAttribute("src"),
          when: Date.now(),
        });
      const next = document.querySelector(".oq-high-five");
      if (next && next !== hand) state.highFives++;
      hand = next;
      if (
        document.querySelector(
          ".oq-answer.is-right,.oq-answer.is-wrong,.oq-answer .oq-mark",
        )
      )
        state.revealed = true;
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  async function shot(view) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => img.decode()));
    });
    const results = await page.evaluate(() => {
      const css = (n) => getComputedStyle(n);
      const logo = document.querySelector(
        'header .oq-logo, header svg[aria-label="Open Quiz"]',
      );
      const problems = [];
      if (!logo || (logo instanceof HTMLImageElement && !logo.naturalWidth))
        problems.push("missing logo");
      const box = logo?.getBoundingClientRect();
      const target = Math.max(130, Math.min(198, innerWidth * 0.45));
      if (
        !box ||
        Math.abs(box.width - target) > 0.5 ||
        Math.abs(box.height - (target * 185) / 872.59) > 1 ||
        box.right > innerWidth
      )
        problems.push("incorrect or clipped logo dimensions");
      if (!document.querySelector("footer")?.textContent.includes("Open Quiz™"))
        problems.push("missing footer trademark");
      if (document.documentElement.scrollWidth > window.innerWidth + 1)
        problems.push("page overflow");
      if (
        logo instanceof HTMLImageElement &&
        ![...document.fonts].some(
          (f) => /Onest/i.test(f.family) && f.status === "loaded",
        )
      )
        problems.push("Onest missing");
      const disallowed = new Set(["rgb(8, 101, 85)", "rgb(165, 47, 32)"]);
      for (const el of document.querySelectorAll("body *")) {
        if (!el.getClientRects().length) continue;
        const s = css(el);
        if (
          el.matches(".oq-answer,.richLabel,form.player") &&
          el.scrollWidth > el.clientWidth + 2
        )
          problems.push("overflow " + el.className);
        if (
          el.closest(
            ".is-right,.is-wrong,.reviewLine,.error,.danger,.mark,.gridCell,[role=alert],.gradeBanner .scoreCircle",
          )
        )
          continue;
        if (
          [s.backgroundColor, s.color, s.borderLeftColor].some((c) =>
            disallowed.has(c),
          )
        )
          problems.push(
            "unexpected red/green " +
              el.tagName +
              "." +
              String(el.className).slice(0, 26),
          );
      }
      return {
        problems: [...new Set(problems)],
        box: box && {
          x: box.x + scrollX,
          y: box.y + scrollY,
          w: box.width,
          h: box.height,
        },
      };
    });
    for (const issue of results.problems)
      issues.push(name + " " + view + " " + issue);
    const filename = name + "-" + view + ".png";
    const image = PNG.sync.read(
      await page.screenshot({ path: join(output, filename), fullPage: true }),
    );
    // The approved SVG draws the T and M in its final 5.2%. Check the painted
    // pixels in each letter against the background, even behind a dimmed dialog.
    if (results.box) {
      const { x, y, w, h } = results.box;
      const red = (dx, dy) =>
        image.data[
          4 * (Math.floor(y + dy * h) * image.width + Math.floor(x + dx * w))
        ];
      const paper = red(0.97, 0.17);
      for (const [letter, left, right] of [
        ["T", 0.949, 0.969],
        ["M", 0.975, 0.999],
      ]) {
        let ink = 0;
        for (let px = left; px < right; px += 1 / w)
          for (let py = 0.31; py < 0.43; py += 1 / h)
            if (paper - red(px, py) > 25) ink++;
        check(
          ink >= 2,
          name + " " + view + " missing visible " + letter + " in trademark",
        );
      }
    }
    screens.push(filename);
  }
  return {
    fixture,
    page,
    shot,
    async close() {
      const report = await page.evaluate(() => window.oqReport);
      errors.push(...report.violations);
      await page.close();
      return report;
    },
  };
}

async function demo(width) {
  const { page, shot, close } = await newPage("demo", width);
  try {
    await page.goto(local + "/#admin");
    const edit = page.getByRole("button", { name: "Manage teachers" }).first();
    await edit.waitFor();
    await shot("admin");
    await edit.click();
    await page.locator("dialog[open]").waitFor();
    await shot("dialog");
    await page.keyboard.press("Escape");
    await page.locator('#roles a[href="#teacher"]').click();
    await page.getByText("New assignment", { exact: true }).first().waitFor();
    await shot("teacher");
    await page.locator("a.rosterRow").first().click();
    await page.locator(".detailsGrid").waitFor();
    await shot("learner");
    await page.locator("a.taskrow").first().click();
    await page.getByRole("heading", { name: "Student results" }).waitFor();
    await shot("student-results");
    await page.getByRole("link", { name: "All results" }).click();
    await page.getByRole("button", { name: /Cancel assignment/ }).waitFor();
    await shot("assignment");
    await page.locator('#roles a[href="#teacher"]').click();
    await page.locator('a[href$="/new"]').first().click();
    await page.getByRole("heading", { name: "Choose questions" }).waitFor();
    await shot("choose");
    await page.locator(".picker input[type=checkbox]").first().check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("heading", { name: "Assignment details" }).waitFor();
    await shot("details");
    await page.locator('#roles a[href="#student"]').click();
    await page.locator("a.practiceCard").first().waitFor();
    await shot("student");
    await page
      .locator("a.practiceCard")
      .filter({ hasText: "Unit rates" })
      .first()
      .click();
    await page.locator("form.player").waitFor();
    await shot("question");
    // Exercise the demo's local scorer with all four controls. Move to numeric
    // and matching inputs with Tab and check their keyboard focus indicators.
    const submit = () =>
      page.locator('form.player [type="submit"]').press("Enter");
    await page.locator("input[type=radio]").first().press("Space");
    await submit();
    await page.locator("input[type=checkbox]").first().press("Space");
    await nextAnswer(page);
    await page.keyboard.press("Space");
    await submit();
    const focus = async (selector) => {
      const field = page.locator(selector);
      await field.waitFor();
      await nextAnswer(page);
      assert.ok(
        await field.evaluate(
          (el) =>
            el.matches(":focus-visible") &&
            getComputedStyle(el).outlineStyle !== "none",
        ),
        "Missing keyboard focus for " + selector,
      );
    };
    await focus("input[name=number]");
    const numeric = page.locator("input[name=number]");
    await numeric.fill("3");
    await page.getByRole("button", { name: "Fraction bar" }).click();
    await page.keyboard.type("4");
    assert.equal(await numeric.inputValue(), "3/4");
    await numeric.blur();
    await page.locator(".prettyValue mfrac").waitFor();
    await shot("fraction-preview");
    await numeric.focus();
    await numeric.fill("2.50");
    await shot("numeric");
    await submit();
    for (const [field, key] of [
      ["x", "2"],
      ["y", "3"],
      ["z", "2"],
    ]) {
      await focus('select[name="' + field + '"]');
      await page.keyboard.press(key);
    }
    await shot("matching");
    await submit();
    await page.locator(".gradeBanner").waitFor();
    assert.match(await page.locator(".gradeBanner").innerText(), /4 of 4/);
    await page.locator(".narrow a.back").first().click();
    await page
      .locator("a.practiceCard")
      .filter({ hasText: "Fraction review" })
      .first()
      .click();
    await page.locator(".gradeBanner").waitFor();
    await shot("result");
  } finally {
    await close();
  }
}

async function keyboard(page, number, exerciseAll) {
  const labels = page.locator("form.player .oq-answer");
  assert.deepEqual(
    (await labels.locator(".oq-letter").allTextContents()).map((t) => t.trim()),
    ["A", "B", "C", "D"],
  );
  if (number === 2)
    assert.deepEqual(
      (await labels.locator(".richLabel").allTextContents()).map((t) =>
        t.trim(),
      ),
      ["21", "35", "12", "19"],
      "bank labels are not repeated alongside display letters",
    );
  // Start before the answer group and use native Tab, arrows and Space.
  await page
    .locator("form.player")
    .evaluate((el) => el.closest(".narrow")?.querySelector("h1")?.focus());
  const input = page.locator(".oq-answer input:focus-visible");
  for (let i = 0; i < 12 && !(await input.count()); i++)
    await page.keyboard.press("Tab");
  assert.equal(
    await input.count(),
    1,
    "Cannot reach the first answer by keyboard",
  );
  async function verify(index) {
    const ring = await labels.nth(index).evaluate((el) => {
      const s = getComputedStyle(el);
      return [
        el.matches(":has(:focus-visible)"),
        s.outlineStyle,
        parseFloat(s.outlineWidth),
        s.outlineColor,
      ];
    });
    assert.ok(
      ring[0] &&
        ring[1] !== "none" &&
        ring[2] >= 2 &&
        ring[3] !== "rgba(0, 0, 0, 0)",
      "Missing visible focus at " + index + " " + JSON.stringify(ring),
    );
  }
  const multi = number === 2;
  if (exerciseAll) {
    for (let i = 0; i < 4; i++) {
      await verify(i);
      await page.keyboard.press("Space");
      assert.ok(await labels.nth(i).locator("input").isChecked());
      if (multi && i > 1) await page.keyboard.press("Space");
      if (i < 3) {
        if (multi) await nextAnswer(page);
        else await page.keyboard.press("ArrowDown");
      }
    }
    if (!multi) await page.keyboard.press("ArrowDown");
  } else {
    await verify(0);
    await page.keyboard.press("Space");
    if (multi) {
      await nextAnswer(page);
      await page.keyboard.press("Space");
    }
  }
}
async function school(width, options) {
  const { page, shot, fixture, close } = await newPage(
    "school",
    width,
    options,
  );
  const prefix = width + " " + options.label;
  const practice = !options.hidden && !options.assessment;
  const submit = () => page.locator("form.player [type=submit]").press("Enter");
  const action = (name) => page.getByRole("button", { name, exact: true });
  try {
    await page.goto(local + "/#join=B2C3D4E5&assignment=" + taskId);
    const pin = page.locator("input[name=pin]");
    await pin.waitFor();
    if (practice) {
      await shot("signin");
      const report = await page.evaluate(async () => {
        const { renderParts, stackedText } = await import("/tour/content.js");
        const expressions = [
          "8 + 3/n",
          "8 + n/3",
          "3/4x + 2",
          "3 1/2",
          "2d/(u + v)",
          "(2x + 3)/4",
          "(30 sec / 100 m)",
          "4/√3",
          "log(5) / log(10b)",
          "¾",
          "−5/−8",
        ];
        const layout = renderParts([
          ["p", {}, ...expressions],
          [
            "math",
            {},
            ["mrow", {}, ["mi", {}, "n"], ["mo", {}, "/"], ["mn", {}, "3"]],
          ],
        ]);
        return {
          ratios: [...layout.querySelectorAll("mfrac")].map((f) =>
            [...f.children].map((t) => t.textContent),
          ),
          date: stackedText("12/27/2026"),
        };
      });
      assert.deepEqual(report.ratios, [
        ["3", "n"],
        ["n", "3"],
        ["3", "4"],
        ["1", "2"],
        ["2d", "u + v"],
        ["2x + 3", "4"],
        ["30 sec", "100 m"],
        ["4", "√3"],
        ["log(5)", "log(10b)"],
        ["3", "4"],
        ["5", "−8"],
        ["n", "3"],
      ]);
      assert.deepEqual(report.date, ["12/27/2026"]);
    }
    await pin.fill("123456");
    await action("Open quiz").press("Enter");
    if (options.timed) {
      await action("Start timer").press("Enter");
      if (practice) {
        await page.locator(".oq-countdown").waitFor();
        await shot("countdown");
        assert.equal(fixture.starts.length, 0);
      }
    }
    for (let number = 1; number <= 4; number++) {
      await page
        .locator(".qprogress")
        .filter({ hasText: "Question " + number + " of 4" })
        .waitFor({ timeout: 7400 });
      await keyboard(page, number, practice && number <= 2);
      if (options.timed && number === 1) {
        assert.equal(fixture.starts.length, 1);
        const counts = await page.evaluate(() => window.oqReport.counts);
        if (options.assessment) assert.deepEqual(counts, []);
        else {
          assert.deepEqual(
            counts.map((v) => v.text),
            ["3", "2", "1", "Go!"],
          );
          for (const [i, src] of [3, 2, 1, 4].entries()) {
            assert.equal(counts[i].src, "/tour/hand-" + src + ".svg");
            const end = counts[i + 1]?.when || fixture.starts[0];
            assert.ok(
              end - counts[i].when >= 925,
              "Countdown consumed part of the timer",
            );
          }
        }
      }
      if (practice && number === 1) {
        // Deliberately wrong first answer, then a correct retry. Only the submitted
        // answer should be marked. A retry counts toward the fourth success.
        await page.keyboard.press("ArrowDown");
        await shot("selected");
        await submit();
        await action("Try again").waitFor();
        assert.equal(
          await page
            .locator(".oq-answer.is-wrong:has(:checked) .oq-mark")
            .count(),
          1,
        );
        assert.equal(await page.locator(".oq-answer.is-right").count(), 0);
        assert.match(await page.locator("form.player").innerText(), /Not yet/i);
        await shot("wrong");
        await action("Try again").press("Enter");
        await keyboard(page, number, false);
      }
      if (practice && number === 3) {
        await shot("pictures");
        const enlarge = page.locator(".oq-answer .diagramScale").first();
        if (await enlarge.isVisible()) {
          await enlarge.scrollIntoViewIfNeeded();
          const clickable = await enlarge.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              ),
            );
          });
          check(clickable, prefix + " answer overlay intercepts diagram zoom");
          if (clickable) {
            await enlarge.click();
            assert.equal(await enlarge.getAttribute("aria-pressed"), "true");
            await enlarge.press("Enter");
            assert.equal(await enlarge.getAttribute("aria-pressed"), "false");
          }
        }
      }
      if (practice && number === 4) {
        await shot("math");
        const overflow = await page
          .locator(".oq-answer .figureScroll")
          .evaluateAll((ports) => {
            const faults = [];
            for (const el of ports) {
              if (el.scrollWidth <= el.clientWidth + 1) continue;
              if (
                !getComputedStyle(
                  el.closest(".richLabel"),
                  "::after",
                ).content.includes("Scroll")
              )
                faults.push("long formula missing scroll hint");
              if (el.tabIndex !== 0 || !el.hasAttribute("aria-label"))
                faults.push("not keyboard accessible");
              el.scrollIntoView({ block: "center" });
              const rect = el.getBoundingClientRect();
              if (
                !el.contains(
                  document.elementFromPoint(
                    rect.x + rect.width / 2,
                    rect.y + rect.height / 2,
                  ),
                )
              )
                faults.push("answer overlay intercepts formula scroll");
              el.scrollLeft = el.scrollWidth;
              if (
                el.querySelector("mrow").getBoundingClientRect().right >
                rect.right + 2
              )
                faults.push("last term unreachable");
              el.scrollLeft = 0;
            }
            return [...new Set(faults)];
          });
        check(!overflow.length, prefix + " " + overflow.join(", "));
      }
      await submit();
      if (practice && number < 4) {
        await action("Continue").waitFor();
        const chosen = number === 2 ? 2 : 1;
        assert.equal(
          await page
            .locator(".oq-answer.is-right:has(:checked) .oq-mark")
            .count(),
          chosen,
        );
        assert.equal(
          await page
            .locator(".oq-answer:is(.is-right,.is-wrong):not(:has(:checked))")
            .count(),
          0,
        );
        assert.match(
          await page.locator("form.player").innerText(),
          /That[’']s right/i,
        );
        if (number === 1 || number === 2)
          await shot(number === 1 ? "right" : "multi");
        await action("Continue").press("Enter");
      }
      if (practice && number === 4) {
        const hand = page.locator(".oq-high-five");
        await hand.waitFor();
        assert.equal(await hand.count(), 1);
        assert.equal(
          await hand.locator(".oq-move").count(),
          options.reduce ? 0 : 1,
        );
        assert.equal(
          await hand.locator(".oq-still").count(),
          options.reduce ? 1 : 0,
        );
        await page.getByRole("heading", { name: /High five/i }).waitFor();
        assert.match(
          await page.evaluate(
            () => document.activeElement?.textContent?.trim() || "",
          ),
          /^High five!?$/i,
          "High five heading must receive focus",
        );
        if (!options.reduce)
          await page.waitForFunction(
            () =>
              document.querySelector(".oq-high-five")?.getCurrentTime() > 0.9,
          );
        await shot("high-five");
        await action("Keep going").press("Enter");
        if (await action("Continue").isVisible())
          await action("Continue").press("Enter");
      }
    }
    await page.locator(".gradeBanner").waitFor();
    await shot("results");
    if (practice) {
      const actions = fixture.observations.map((e) => e.action);
      assert.ok(
        actions.includes("answer_selected") &&
          actions.includes("question_view") &&
          actions.includes("answer_submit"),
        "interaction events missing",
      );
      assert.doesNotMatch(
        JSON.stringify(fixture.observations),
        /123456|Sam Rivera|local-test-only/,
      );
    }
    const outcomes = await page.evaluate(() => window.oqReport);
    assert.equal(outcomes.highFives, practice ? 1 : 0);
    assert.equal(fixture.responses.length, 4);
    if (practice) {
      assert.equal(fixture.attempts.get("one"), 2);
      assert.match(
        await page.locator(".gradeBanner").innerText(),
        /3 of 4/i,
        "Celebration must not change first-attempt marks",
      );
    } else {
      assert.equal(
        outcomes.revealed,
        false,
        "Answer revealed during assessment or while marks were withheld",
      );
      if (options.hidden) {
        assert.equal(await page.locator(".reviewLine").count(), 0);
        assert.match(
          await page.locator(".gradeBanner").innerText(),
          /release/i,
        );
      }
    }
  } catch (error) {
    const main = await page
      .locator("#main")
      .innerText({ timeout: 250 })
      .catch(() => "");
    throw Error(prefix + " " + error.message + " | " + main.slice(-240));
  } finally {
    await close();
  }
}
async function run(label, fn) {
  try {
    await fn();
    console.log("Completed " + label);
  } catch (err) {
    issues.push(label + " " + String(err.message).slice(0, 570));
    console.error(issues.at(-1));
  }
}
try {
  await preflight();
  const executablePath = process.env.OPENQUIZME_HEADLESS_SHELL;
  if (executablePath)
    assert.match(executablePath, /chrome-headless-shell(?:\.exe)?$/);
  browser = await chromium.launch({
    headless: true,
    executablePath,
    args: [
      "--disable-background-networking",
      "--disable-extensions",
      "--disable-sync",
    ],
  });
  await run("Finish with a blank", async () => {
    const { page, fixture, close } = await newPage("school", 1024, {
      editor: true, timed: false, assessment: true, label: "finish",
    });
    try {
      await page.goto(local + "/#join=B2C3D4E5&assignment=" + taskId);
      await page.locator("input[name=pin]").fill("123456");
      const click = (name) => page.getByRole("button", { name, exact: true }).click();
      await click("Open quiz");
      await click("Finish · 1 blank");
      await page.getByText(/1 question is blank/).waitFor();
      await click("Cancel");
      await click("Finish · 1 blank");
      await click("Hand in");
      await page.locator(".scoreCircle").waitFor();
      assert.equal(await page.locator(".scoreCircle").innerText(), "0%");
      assert.match(await page.locator(".reviewLine").innerText(), /No answer/);
      assert.equal(fixture.responses.length, 0);
      await page.getByRole("link", { name: "My assignments" }).first().click();
      await page.locator(".practiceCard .resultLink").waitFor();
      assert.equal(await page.getByText("Resume", { exact: true }).count(), 0);
    } finally {
      await close();
    }
  });
  await run("Math layout", async () => {
    const { page, close } = await newPage("school", 1024, {
      editor: true, timed: false, assessment: true, label: "equations",
    });
    try {
      await page.setViewportSize({width:1024, height:768});
      await page.goto(local + "/#join=B2C3D4E5&assignment=" + taskId);
      await page.locator("input[name=pin]").fill("123456");
      const click = (name) => page.getByRole("button", { name, exact: true }).click();
      await click("Open quiz");
      await page.locator("math-field").waitFor();
      await click("Fraction");
      const layout = await page.evaluate(async () => {
        const {renderParts} = await import("/tour/content.js");
        const atom = s => [s === "x" ? "mi" : /^[0-9]/.test(s) ? "mn" : "mo", {}, s];
        const expr = (...s) => ["math", {}, ["mrow", {}, ...s.map(x => Array.isArray(x) ? x : atom(x))]];
        const holder = document.createElement("span");
        holder.className = "richQuestion";
        holder.append(renderParts([
          "Solve ", expr("3","x","−","8","=","−","14"), ". ",
          expr("(",["mfrac",{},atom("3"),atom("4")],")","x"), ". ",
          expr("3","(","x","−","2",")","=","x","+","10"), ".",
        ]));
        document.querySelector("legend").replaceChildren(holder);
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const [signed, bracketed] = holder.querySelectorAll("math");
        const [binary,, unary] = signed.querySelectorAll("mo");
        const bounds = el => el.getBoundingClientRect();
        const gap = node => bounds(node.nextElementSibling).left - bounds(node).right;
        const fraction = bounds(bracketed.querySelector("mfrac"));
        const scroll = holder.querySelector(".figureScroll");
        const formula = bounds(scroll.querySelector("math"));
        const style = getComputedStyle(scroll);
        // A fitting formula has no scroll box. Check its actual painted
        // bounds against the legend. An overflowing one must still fit
        // vertically inside the scroll viewport above any scrollbar.
        const inline = style.display === "contents";
        const viewport = bounds(inline ? holder.closest("legend") : scroll);
        const content = document.querySelector("math-field").shadowRoot.querySelector('[part="content"]');
        const selection = bounds(content.querySelector(".ML__selected"));
        return {
          signs: gap(unary) < 1 && gap(binary) > 1,
          brackets: [...bracketed.querySelectorAll("mo")].every(el =>
            bounds(el).top <= fraction.top + 1 && bounds(el).bottom >= fraction.bottom - 1),
          noVerticalScroll: (inline || (style.overflowY === "hidden" && scroll.scrollHeight <= scroll.clientHeight + 1)) &&
            formula.height > 0 && formula.top >= viewport.top - 1 &&
            formula.bottom <= (inline ? viewport.bottom : viewport.top + scroll.clientHeight) + 1,
          fractionVisible: selection.top >= bounds(content).top && selection.bottom <= bounds(content).bottom,
        };
      });
      assert.deepEqual(layout, {signs:true, brackets:true, noVerticalScroll:true, fractionVisible:true});
    } finally {
      await close();
    }
  });
  await run("Written math", async () => {
    const { page, fixture, close } = await newPage("school", 390, {
      writing:true, assessment:true, timed:false, hidden:true, label:"steps",
    });
    try {
      await page.goto(local + "/#join=B2C3D4E5&assignment=" + taskId);
      await page.locator("input[name=pin]").fill("123456");
      const click = name => page.getByRole("button", {name,exact:true}).click();
      await click("Open quiz");
      const field = page.locator("textarea[name=writing]");
      await field.fill("2  5");
      assert.ok(await field.evaluate(el =>
        document.querySelector(".questionJump").getBoundingClientRect().top - el.getBoundingClientRect().bottom >= 12));
      await field.evaluate(e => e.setSelectionRange(2,2));
      await click("Multiply");
      await click("Fraction");
      await page.getByLabel("Numerator").fill("3");
      await page.getByLabel("Denominator").fill("4");
      await click("Insert fraction");
      await click("Divide");
      assert.equal(await field.inputValue(),"2 ×3/4÷ 5");
      await page.locator(".stepsPreview mfrac").waitFor();
      assert.ok(await field.evaluate(el => {
        const gap = document.querySelector(".questionJump").getBoundingClientRect().top - el.getBoundingClientRect().bottom;
        return getComputedStyle(el).backgroundColor === "rgb(255, 255, 255)" && gap >= 12 &&
          document.documentElement.scrollWidth <= innerWidth;
      }));
      await click("Submit answer");
      await page.locator(".gradeBanner").waitFor();
      assert.equal(fixture.responses[0].answer, "2 ×3/4÷ 5");
    } finally {
      await close();
    }
  });
  await run("Submit on a school laptop", async () => {
    const { page, close } = await newPage("school", 1024, {
      editor:true, assessment:true, timed:false, label:"laptop",
    });
    try {
      await page.setViewportSize({width:1024, height:768});
      await page.goto(local + "/#join=B2C3D4E5&assignment=" + taskId);
      await page.locator("input[name=pin]").fill("123456");
      const action = name => page.getByRole("button", {name,exact:true});
      await action("Open quiz").click();
      await page.locator("math-field").waitFor();
      await page.evaluate(() => document.fonts.ready);
      for (const fraction of [false, true]) {
        if (fraction) await action("Fraction").click();
        const box = await action("Submit answer").boundingBox();
        const offset = await page.evaluate(() => window.scrollY);
        assert.equal(offset, 0);
        assert.ok(box && box.y + box.height <= 768, "Submit ends at " + (box.y + box.height));
        const keys = await page.locator(".entryPad button").evaluateAll(buttons =>
          buttons.every(b => b.clientHeight + 2 >= 44 && b.clientWidth + 2 >= 44));
        assert.ok(keys);
      }
      await action("Type instead").click();
      await page.locator("input[name=number]").waitFor();
      assert.equal(await page.locator(".entryPad").isVisible(), false);
    } finally {
      await close();
    }
  });
  await run("Shared sign-in", async () => {
    const { page, close } = await newPage("school", 390, {
      admin:true, timed:false, label:"shared",
    });
    try {
      const click = name => page.getByRole("button", { name, exact:true }).click();
      const joinCode = page.locator("input[name=joinCode]");
      const pin = page.locator("input[name=pin]");
      await page.goto(local + "/#join=B2C3D4E5");
      await pin.fill("123456");
      await click("Join class");
      await click("Sign out");
      await pin.waitFor();
      assert.equal(await pin.inputValue(), "");
      assert.equal(await joinCode.inputValue(), "");
      await page.goto(local + "/?signin#join=B2C3D4E5&mode=icons");
      for (const name of ["sun", "cat", "moon", "tree"]) await click(name);
      await click("Join class");
      await click("Sign out");
      await page.locator(".iconEntry").waitFor();
      assert.equal(await page.locator(".iconEntry").innerText(), "○ ○ ○ ○");
      assert.equal(await joinCode.inputValue(), "");
      await page.reload();
      await page.locator(".iconEntry").waitFor();
      await click("Staff");
      await page.locator("[name=schoolCode]").fill("demo");
      await page.locator("[name=username]").fill("admin");
      await page.locator("[name=password]").fill("synthetic-test-account");
      await click("Sign in");
      await page.getByText("Activity log").waitFor();
      await click("Sign out");
      await page.locator("[name=username]").waitFor();
      assert.equal(await page.evaluate(() => localStorage.length), 0);
    } finally {
      await close();
    }
  });
  await run("Paused assignment card", async () => {
    const {page, fixture, close} = await newPage("school", 390, {
      paused:true, timed:false, label:"paused",
    });
    try {
      for (const started of [false, true]) {
        if (started) fixture.responses.push({itemId:"one", correct:true, answer:["z"]});
        await page.goto(local + "/?signin#join=B2C3D4E5");
        await page.locator("input[name=pin]").fill("123456");
        await page.getByRole("button", {name:"Join class"}).click();
        const card = page.locator(".practiceCard");
        assert.match(await card.innerText(), /Paused/);
        assert.doesNotMatch(await card.innerText(), /Start|Resume/);
        assert.equal(await card.getAttribute("href"), null);
        if (started) assert.match(await card.innerText(), /1 of 4 answered/);
        await page.getByRole("button", {name:"Sign out"}).click();
        await page.locator("input[name=pin]").waitFor();
      }
    } finally {
      await close();
    }
  });
  for (const width of [1240, 390]) {
    await run("Focus lab " + width, async () => {
      const { page, shot, close } = await newPage("school", width, {
        label: "focus",
      });
      try {
        await page.goto(local + "/focus.html");
        await shot("lab");
      } finally {
        await close();
      }
    });
    await run("local teacher picker " + width, async () => {
      const { page, shot, close } = await newPage("school", width, {
        teacher: true,
        label: "picker",
      });
      try {
        const calls = [];
        page.on("request", (r) =>
          calls.push(r.url() + " " + (r.postData() || "")),
        );
        await page.addInitScript(() =>
          Object.defineProperty(navigator, "clipboard", {
            value: { writeText: (s) => (window.copied = s) },
          }),
        );
        await page.goto(local + "/");
        await page.locator("[name=schoolCode]").fill("demo");
        await page.locator("[name=username]").fill("teacher");
        await page.locator("[name=password]").fill("synthetic-test-account");
        const click = (name) =>
          page.getByRole("button", { name, exact: true }).click();
        await click("Sign in");
        await page.getByRole("button", { name: "Ask agent" }).waitFor();
        await shot("class");
        await click("Ask agent");
        await page.locator("dialog input").fill("Alex Example");
        assert.equal(await page.locator(".pickerRow").count(), 2);
        assert.ok(!(await page.locator(".pickerDetails").isVisible()));
        await page.locator(".pickerRow").nth(1).click();
        await page.locator("dialog select").selectOption("practice");
        await click("Copy request");
        const copied = await page.evaluate(() => window.copied);
        assert.match(copied, /learnerId 591b1f64-1ab1-4c4a-ac58-9b8658ef6352/);
        assert.match(copied, /follow_up/);
        assert.doesNotMatch(copied, /alex|example|math 6a|local-test-only/i);
        await shot("request");
        await click("Change");
        await page.locator("dialog input").fill("8ef6352");
        assert.equal(await page.locator(".pickerRow").count(), 1);
        await click("Close");
        await page.locator(".rosterRow[href]").last().click();
        await click("Review tab returns");
        await page.getByText(/1 of 5 answered/).waitFor();
        await page.getByText(/Edited 2s after return/).waitFor();
        await shot("returns");
        assert.doesNotMatch(calls.join(" "), /alex|example|8ef6352.*8ef6352/i);
      } finally {
        await close();
      }
    });
    await run("keypad in student quiz", async () => {
      const { page, shot, fixture, close } = await newPage("school", width, {
        editor: true,
        timed: false,
        label: "math",
      });
      try {
        await page.goto(local + "/#join=B2C3D4E5&assignment=" + taskId);
        await page.locator("input[name=pin]").fill("123456");
        const click = (name) =>
          page.getByRole("button", { name, exact: true }).click();
        await click("Open quiz");
        await page.locator("math-field").waitFor();
        await page.evaluate(() => {
          for (const hidden of [true, false]) {
            Object.defineProperty(document, "hidden", {
              configurable: true,
              value: hidden,
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        });
        await click("Resume");
        await page.locator("math-field").evaluate((m) => {
          const d = new DataTransfer();
          d.setData("text/plain", "7");
          m.dispatchEvent(
            new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: d,
            }),
          );
        });
        assert.equal(await page.locator("input[name=number]").inputValue(), "");
        await click("3");
        await click("Fraction");
        await click("Check answer");
        assert.equal(fixture.responses.length, 0);
        await click("4");
        assert.equal(
          await page.locator("input[name=number]").inputValue(),
          "3/4",
        );
        await shot("entry");
        const request = page.waitForRequest((r) =>
          r.url().endsWith("/responses"),
        );
        await click("Check answer");
        const submitted = (await request).postDataJSON();
        assert.equal(submitted.answer, "3/4");
        await page.waitForTimeout(200);
        const seen = fixture.observations;
        for (const action of [
          "tab_hidden",
          "tab_returned",
          "answer_started",
          "answer_sent",
        ])
          assert.equal(
            seen.filter((e) => e.action === action).length,
            1,
            action,
          );
        assert.equal(
          seen.find((e) => e.action === "answer_sent").id,
          submitted.submissionId,
        );
        assert.equal(fixture.responses.length, 1);
      } finally {
        await close();
      }
    });
    await run("keypad preview", async () => {
      const { page, shot, close } = await newPage("school", width, {
        label: "keypad",
      });
      try {
        await page.goto(local + "/math-entry.html");
        await page.locator("math-field").waitFor();
        const labeled = await page.evaluate(async () => {
          const { entryValue } = await import("/tour/editor.js");
          return ["x=5", "t=-\\frac{3}{4}", "x=5=5"].map((raw) =>
            entryValue(raw, { input: "number" }),
          );
        });
        assert.deepEqual(labeled, ["x=5", "t=-3/4", null]);
        const press = async (...seq) => {
          for (const name of seq)
            await page.getByRole("button", { name, exact: true }).click();
        };
        const value = () => page.locator("input[name=number]").inputValue();
        await press(
          "2",
          "Mixed number",
          "1",
          "Move right",
          "3",
          "Preview answer",
        );
        assert.equal(await value(), "2 1/3");
        await page.locator(".entryResult mfrac").waitFor();
        await press("Type instead", "Math keypad");
        assert.equal(await value(), "2 1/3");
        await press(
          "Equations",
          "x",
          "Power",
          "2",
          "Plus",
          "1",
          "Equals",
          "5",
          "Preview answer",
        );
        assert.equal(await value(), "x^2+1=5");
        await shot("algebra");
        await press(
          "Clear",
          "x",
          "Fraction",
          "2",
          "Move right",
          "Equals",
          "4",
          "Preview answer",
        );
        assert.equal(await value(), "((x)/(2))=4");
        await press("Type instead", "Math keypad");
        assert.equal(await value(), "((x)/(2))=4");
        await press(
          "Fractions",
          "Minus",
          "1",
          "2",
          "Fraction",
          "1",
          "3",
          "Preview answer",
        );
        assert.equal(await value(), "-12/13");
        await press(
          "Numbers",
          "Minus",
          "1",
          "Decimal point",
          "5",
          "Preview answer",
        );
        assert.equal(await value(), "-1.5");
        await press("Clear");
        await page.locator("math-field").click();
        await page.waitForFunction(() =>
          document.activeElement?.matches("math-field"),
        );
        await page.keyboard.type("29");
        await page.waitForTimeout(120);
        assert.equal(await value(), "29");
      } finally {
        await close();
      }
    });
    await run("admin timeline", async () => {
      const { page, shot, close } = await newPage("school", width, {
        admin: true,
        label: "audit",
      });
      try {
        await page.goto(local + "/");
        await page.locator("[name=schoolCode]").fill("demo");
        await page.locator("[name=username]").fill("admin");
        await page.locator("[name=password]").fill("synthetic-test-account");
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page.getByText("Activity log").click();
        await page.getByText("Quiz tab hidden").waitFor();
        await shot("users");
        await page.getByRole("button", { name: "Agent actions" }).click();
        await page.getByText(/Practice coach/).waitFor();
        await shot("agents");
      } finally {
        await close();
      }
    });
    await run("demo " + width, () => demo(width));
    await run("practice " + width, () =>
      school(width, {
        timed: true,
        reduce: width === 390,
        label: width === 390 ? "reduced" : "practice",
      }),
    );
    await run("hidden " + width, () =>
      school(width, { hidden: true, timed: false, label: "hidden" }),
    );
    await run("assessment " + width, () =>
      school(width, { assessment: true, timed: true, label: "assessment" }),
    );
  }
  for (const { name, errors } of pages)
    for (const e of new Set(errors)) issues.push(name + " " + e);
  for (const area of ["demo", "school"]) {
    for (const file of [
      "open-quiz-logo.svg",
      "open-quiz-motion.js",
      "open-quiz-site.css",
    ])
      check(seen.has(area + "/tour/" + file), area + " missing " + file);
    check(
      [...seen].some((s) => s.startsWith(area) && s.endsWith(".woff2")),
      area + " missing local font",
    );
  }
  const summary = {
    screens,
    issues: [...new Set(issues)],
    surfaces: pages.length,
  };
  await writeFile(
    join(output, "checks.json"),
    JSON.stringify(summary, null, 2),
    { mode: 0o600 },
  );
  console.log(
    output,
    summary.surfaces +
      " surfaces, " +
      screens.length +
      " captures, " +
      summary.issues.length +
      " issues",
  );
  if (issues.length) {
    console.error(summary.issues.slice(0, 16));
    process.exitCode = 1;
  }
} finally {
  await browser?.close();
  await rm(build, { recursive: true, force: true });
}
