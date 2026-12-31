// Run after the school build with node tests/quiz-layout.mjs.
// Render the shipped school components in isolation. No server or logins.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const { chromium, webkit } = createRequire(
  new URL("../school-ts/package.json", import.meta.url),
)("playwright");
const root = new URL("../school-ts/public/", import.meta.url);
const origin = "http://127.0.0.1:8766";
const laptop = { width: 1024, height: 768 };
const phone = { width: 390, height: 844 };

async function open(browser, deviceScaleFactor = 1) {
  const page = await browser.newPage({
    viewport: laptop,
    deviceScaleFactor,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4000);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || !/^\/(?:tour\/[\w.-]+)?$/.test(url.pathname))
      return route.abort();
    const file = url.pathname.slice(1) || "index.html";
    // Keep the real shell and assets. Supply synthetic page data below.
    if (file === "tour/tour.js")
      return route.fulfill({ contentType: "text/javascript", body: "" });
    return route.fulfill({ path: fileURLToPath(new URL(file, root)) });
  });
  await page.goto(origin);
  await page.evaluate(async () => {
    const { studentPage, questionView } = await import("/tour/student.js");
    const { answerReview, h, showDialog } = await import("/tour/ui.js");
    const main = document.getElementById("main");
    main.removeAttribute("aria-busy");
    document.querySelector("#roles").append(h("button", "plain", "Sign out"));
    let controller;
    window.present = async (
      item,
      view = "student",
      answer = null,
      extra = {},
    ) => {
      document.querySelector("dialog[open]")?.close();
      controller?.abort();
      controller = new AbortController();
      const task = {
        id: "example",
        title: "Math review",
        mode: "assessment",
        itemCount: 1,
        items: [item],
        maxAttempts: 1,
        runNumber: 1,
        answeredCount: 0,
        finished: false,
        drafts: [],
        responses: [],
        ...extra,
      };
      if (view === "results")
        Object.assign(task, {
          finished: true,
          answeredCount: 1,
          pointsEarned: 1,
          pointsPossible: 2,
          correctCount: 1,
          responses: [
            {
              itemId: item.id,
              answer,
              working: extra.working,
              correct: true,
              points: 1,
            },
          ],
        });
      window.sent = [];
      const ctx = {
        section: { id: "math" },
        page: "practice",
        detail: task.id,
        root: "/classes/math",
        base: "#student",
        signal: controller.signal,
        delivery: true,
        personal: true,
        call: async (path, method, data) => {
          if (method) window.sent.push({ path, method, data });
          if (path.split("?")[0].endsWith("/practice")) return { data: [task] };
          if (path.endsWith("/responses"))
            return {
              itemId: item.id,
              answer: data.answer,
              attemptNumber: 1,
              correct: false,
            };
          if (method) return { version: 1 };
          return task;
        },
      };
      const body =
        view === "teacher"
          ? h("div", "panel", questionView(item, true))
          : view === "mark"
            ? h(
                "div",
                "panel",
                answerReview(
                  item,
                  { answer, working: extra.working, points: 1, correct: true },
                  1,
                  task.solutions?.[item.id],
                ),
              )
            : await studentPage(ctx);
      if (view === "mark") {
        main.replaceChildren();
        showDialog("Example", body, "Save", () => {});
      } else main.replaceChildren(body);
      window.scrollTo(0, 0);
    };
  });
  return page;
}
async function painted(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
  });
}
async function show(page, item, view, answer, extra) {
  await page.evaluate(
    (args) => window.present(...args),
    [
      { id: "q", subject: "Mathematics", ...item },
      view || "student",
      answer,
      extra || {},
    ],
  );
  await painted(page);
}
function choices(options, multiple = false) {
  return {
    stem: "Which expression is equivalent?",
    itemType: multiple ? "MultipleResponse" : "MultipleChoice",
    config: {
      options,
      order: Object.keys(options),
      min: 1,
      max: multiple ? Object.keys(options).length : 1,
    },
  };
}

async function choiceMath(page, engine) {
  if (engine === "chromium") {
    const visible = await page.evaluate(() => {
      const box = document.createElement("div");
      box.style.cssText =
        "width:100px;height:100px;overflow:scroll;position:absolute";
      document.body.append(box);
      const gutter = box.offsetWidth - box.clientWidth;
      box.remove();
      return gutter;
    });
    assert(visible > 0, "Chromium must show standard scroll bars");
  }
  const frac = ["mfrac", {}, ["mn", {}, "3"], ["mn", {}, "4"]];
  const item = choices({
    a: "(3/4)x",
    b: "3/4",
    c: "(3/4)x",
    d: "x + 1",
    e: "x²",
    f: "√16",
    g: "3x − 8",
  });
  item.layout = {
    body: [["p", {}, item.stem]],
    options: {
      a: ["(3/4)x"],
      b: ["3/4"],
      c: [
        ["math", {}, ["mo", {}, "("], frac, ["mo", {}, ")"], ["mi", {}, "x"]],
      ],
      d: ["x + 1"],
      e: [["math", {}, ["msup", {}, ["mi", {}, "x"], ["mn", {}, "2"]]]],
      f: [["math", {}, ["msqrt", {}, ["mn", {}, "16"]]]],
      g: [
        [
          "math",
          {},
          ["mn", {}, "3"],
          ["mi", {}, "x"],
          ["mo", {}, "−"],
          ["mn", {}, "8"],
        ],
      ],
    },
  };
  for (const view of ["student", "teacher", "results"]) {
    for (const type of ["MultipleChoice", "MultipleResponse"]) {
      await show(
        page,
        {
          ...item,
          itemType: type,
          config: { ...item.config, max: type === "MultipleChoice" ? 1 : 7 },
        },
        view,
        item.config.order,
      );
      const math = page.locator(".richLabel math");
      assert.equal(await math.count(), 6);
      const issues = await math.evaluateAll((nodes) =>
        nodes.flatMap((node, i) => {
          const errors = [];
          for (let parent = node; parent; parent = parent.parentElement) {
            if (getComputedStyle(parent).overflowY !== "visible") {
              parent.scrollTop = 99;
              const clip = parent.getBoundingClientRect();
              const cut = [node, ...node.querySelectorAll("*")].some(
                (child) => {
                  const r = child.getBoundingClientRect();
                  return (
                    r.top < clip.top - 0.5 ||
                    r.bottom > clip.top + parent.clientHeight + 0.5
                  );
                },
              );
              if (
                cut ||
                parent.scrollTop ||
                parent.scrollHeight > parent.clientHeight + 1
              )
                errors.push([i, parent.localName, parent.scrollTop, cut]);
            }
            if (parent.matches(".richLabel")) break;
          }
          return errors;
        }),
      );
      assert.deepEqual(
        issues,
        [],
        view + " " + type + " vertical scroll/clip " + JSON.stringify(issues),
      );
      if (view === "student" && engine === "chromium") {
        await math.first().hover();
        await page.mouse.wheel(0, 100);
        await page.waitForFunction(() => window.scrollY > 0);
        assert.equal(await math.first().evaluate((el) => el.scrollTop), 0);
      }
    }
  }
  await page.setViewportSize(phone);
  const terms = Array.from({ length: 32 }, () => [
    ["mi", {}, "x"],
    ["mo", {}, "+"],
  ]).flat();
  item.layout.options.a = [
    ["math", {}, ...terms, ["mo", {}, "("], frac, ["mo", {}, ")"]],
  ];
  await show(page, item);
  const frame = page.locator(".richLabel .equationScroll").first();
  assert(
    await frame.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      const r = el
        .querySelector("math > mo:last-child")
        .getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return (
        el.scrollLeft > 0 &&
        r.right <= box.right + 1 &&
        r.top >= box.top + 1 &&
        r.bottom <= box.top + el.clientHeight - 1 &&
        document.documentElement.scrollWidth <= innerWidth
      );
    }),
    "Long choice scrolls to its last term without moving the whole page sideways",
  );
}

const writing = {
  itemType: "WrittenResponse",
  stem: "Show your steps.",
  config: { maxPoints: 2 },
};
async function brackets(page) {
  const cases = [
    ["(3/4)x", 1],
    ["(3/4)²", 1],
    ["(2x/3) = 8", 1],
    ["(½)x", 1],
    ["(-3/4)x", 1],
    ["(−3/4)x", 1],
    ["5 - (-1/2)", 1],
    ["(-3/4)(-1/2)", 2],
    ["2(x + 3/4) = 8", 1],
    ["[x - 3/4] = 2", 1],
    ["(3/4 + 1/2) × 8", 1],
    ["2((3/4)x + 1) = 8", 2],
    ["(1 1/2) × 4", 1],
    ["A class of 24 (about 3/4 of them walk)", 0],
    ["In part (a) 3/4 of the 24 students walk", 0],
    ["(3/4", 0],
    ["3/4)", 0],
    ["(3/4 + (x - 1))", 1],
    ["(3/4]", 0],
  ];
  await mockSpeech(page);
  async function verify(selector, text, pairs) {
    const counts = await page
      .locator(selector)
      .first()
      .evaluate((el) => {
        const marks = Array.from(el.querySelectorAll("mo")).filter(
          (m) =>
            /^[()[\]]$/.test(m.textContent) &&
            m.parentElement.querySelector("mfrac"),
        );
        const short = marks.filter((mark) => {
          const box = mark.getBoundingClientRect();
          return [...mark.parentElement.querySelectorAll("mfrac")].some(
            (frac) => {
              const r = frac.getBoundingClientRect();
              return r.top < box.top - 1 || r.bottom > box.bottom + 1;
            },
          );
        });
        const range = document.createRange();
        range.selectNodeContents(el);
        return [
          marks.length,
          short.length,
          range.toString().replace(/[^()[\]]/g, ""),
        ];
      });
    assert.deepEqual(
      counts,
      [pairs * 2, 0, text.replace(/[^()[\]]/g, "")],
      selector + " " + text + " " + JSON.stringify(counts),
    );
  }
  for (const [text, pairs] of cases) {
    const item = choices({ a: text, b: "0" });
    item.stem = text;
    // Exercise layouts saved with separate fraction nodes as well as raw text.
    const saved = text
      .split(/(\d+\/\d+)/)
      .filter(Boolean)
      .map((t) =>
        /^\d+\/\d+$/.test(t)
          ? [
              "math",
              {},
              ["mfrac", {}, ...t.split("/").map((n) => ["mn", {}, n])],
            ]
          : t,
      );
    item.layout = {
      body: [["p", {}, ...saved]],
      options: { a: [text], b: ["0"] },
    };
    for (const view of ["student", "teacher", "results"]) {
      await show(page, item, view, ["a"]);
      await verify(".richQuestion", text, pairs);
      await verify(".richLabel", text, pairs);
      if (view === "student" && pairs) {
        const said = await page.evaluate(() => {
          window.heard = [];
          document
            .querySelector('button[aria-label="Listen to question"]')
            .click();
          document
            .querySelector('button[aria-label="Listen to choice A"]')
            .click();
          return window.heard;
        });
        assert.equal(said.length, 2);
        assert.equal(said[0], said[1] + ". Choose one answer");
        if (text.includes("(-") || text.includes("(−"))
          assert.match(
            said[0],
            /open parenthesis (negative|minus) (three fourths|one half)/,
          );
        if (text.startsWith("5 -"))
          assert.match(said[0], /5 minus open parenthesis/);
        if (text === "(3/4 + 1/2) × 8")
          assert.match(
            said[0],
            /three fourths plus one half close parenthesis times 8/,
          );
        if (text.startsWith("["))
          assert.match(
            said[0],
            /open bracket x minus three fourths close bracket/,
          );
      }
    }
    await show(page, writing);
    await page.locator("textarea").fill(text);
    await painted(page);
    await verify(".stepsPreview", text, pairs);
    for (const view of ["results", "mark"]) {
      await show(page, writing, view, text);
      await verify(".answer .rubricText", text, pairs);
    }
  }
  await page.setViewportSize(phone);
  await show(page, choices({ a: "(" + "x + ".repeat(30) + "3/4)", b: "1" }));
  const frame = page.locator(".richLabel .equationScroll");
  assert(
    await frame.evaluate(
      (el) =>
        el.scrollWidth > el.clientWidth &&
        document.documentElement.scrollWidth <= innerWidth,
    ),
  );
}

const laptops = [
  [1024, 768],
  [1366, 768],
  [1280, 720],
  [1366, 650],
  [1024, 650],
];
const short = {
  itemType: "ShortAnswer",
  stem: "What is one half?",
  config: { forms: ["integer", "fraction"], unit: "" },
};
const matching = {
  itemType: "Matching",
  stem: "Match each rate.",
  config: {
    options: { one: "4", two: "5", three: "6" },
    targets: { a: "2 + 2", b: "2 + 3", c: "3 + 3" },
  },
};
const longChoice = {
  ...choices({ a: "1", b: "2", c: "3", d: "4" }, true),
  stem: "Read the information. ".repeat(120) + "Which answers fit?",
};

async function submitVisible(page, where) {
  const info = await page
    .locator(".playActions button[type=submit]")
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return {
        top: b.top,
        bottom: b.bottom,
        height: b.height,
        viewport: innerHeight,
        scrollY,
        visible: el.contains(
          document.elementFromPoint(b.left + b.width / 2, b.bottom - 3),
        ),
      };
    });
  assert(
    info.top >= 0 &&
      info.height >= 44 &&
      info.bottom <= info.viewport &&
      info.visible &&
      info.scrollY === 0,
    where + " " + JSON.stringify(info),
  );
}

async function tabThrough(page, engine) {
  // macOS Safari uses Option-Tab to include links and buttons.
  // MathLive handles plain Tab for placeholders within a fraction.
  await page.locator(".player .listen").first().focus();
  let reached = false;
  for (let i = 0; i < 48; i++) {
    await page.keyboard.press(
      engine === "webkit" &&
        process.platform === "darwin" &&
        !(await page.locator("math-field:focus-within").count())
        ? "Alt+Tab"
        : "Tab",
    );
    await painted(page);
    const state = await page.evaluate(() => {
      const focus = document.activeElement;
      const element = focus.closest(".oq-answer") || focus;
      const r = element.getBoundingClientRect();
      const limit = document
        .querySelector(".playActions")
        .getBoundingClientRect().top;
      return {
        tag: element.tagName,
        name: element.className,
        top: r.top,
        bottom: r.bottom,
        limit,
        done: !!focus.closest(".playActions"),
      };
    });
    if (state.done) {
      reached = true;
      break;
    }
    assert(
      state.top >= -1 && state.bottom <= state.limit + 1,
      "Tab obscured " + JSON.stringify(state),
    );
  }
  assert(reached, "Tab must reach the actions");
}
async function actions(page, engine) {
  const items = [
    longChoice,
    short,
    { ...short, subject: "English", config: { input: "text" } },
    writing,
    { ...writing, subject: "English" },
    choices({ a: "1", b: "2" }),
    choices({ a: "1", b: "2", c: "3" }),
    choices({ a: "1", b: "2", c: "3", d: "4" }),
    choices({ a: "1", b: "2", c: "3", d: "4" }, true),
    matching,
    { ...matching, layout: { body: [["p", {}, matching.stem]] } },
    { ...longChoice, passageId: "article" },
  ];
  const passages = {
    article: {
      title: "Read this passage",
      text: "A line in the reading text.\n".repeat(75),
    },
  };
  for (const [width, height] of laptops) {
    await page.setViewportSize({ width, height });
    for (const item of items) {
      const label = [
        width,
        height,
        item.itemType,
        item.subject,
        item.passageId,
      ].join(" ");
      await show(page, item, "student", null, { passages });
      await submitVisible(page, label);
      if (item === short) {
        await page.locator("math-field").waitFor();
        await page
          .getByRole("button", { name: "Fraction", exact: true })
          .evaluate((el) => el.click());
        await painted(page);
        await submitVisible(page, label + " fraction");
      }
      if (item === writing) {
        await page
          .locator("textarea")
          .fill("4x − 12 = 20\n4x = 32\nx = 32/4 = 8");
        await painted(page);
        await submitVisible(page, label + " preview");
      }
      if (width === 1024 && height === 650) await tabThrough(page, engine);
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      await painted(page);
      const covered = await page.evaluate(() => {
        const top = document
          .querySelector(".playActions")
          .getBoundingClientRect().top;
        return Array.from(
          document.querySelectorAll(
            "fieldset,.oq-answer, textarea, .mathKeys, .entryPad, .questionJump",
          ),
        )
          .filter((el) => el.getBoundingClientRect().bottom > top + 1)
          .map((el) => el.className);
      });
      assert.deepEqual(covered, [], label);
    }
  }
  await show(page, longChoice, "student", null, {
    mode: "practice",
    maxAttempts: 2,
  });
  await page.locator("form.player").evaluate((form) => form.requestSubmit());
  await page.locator(".player .error:not(:empty)").waitFor();
  assert(
    await page
      .locator(".player .error")
      .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
    "A validation error must be visible when Submit is pressed",
  );
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  assert(
    await page
      .locator(".player .error")
      .evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          document.querySelector(".playActions").getBoundingClientRect().top,
      ),
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await tabThrough(page, engine);
  await page
    .locator(".oq-answer input")
    .first()
    .evaluate((el) => el.click());
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelector("form.player").requestSubmit();
  });
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await next.waitFor();
  assert(
    await next.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <= innerHeight &&
        el.offsetHeight >= 44,
    ),
  );
  // CSS viewport sizes at 200% zoom and with a reduced keyboard viewport.
  for (const [width, height] of [
    [683, 384],
    [512, 325],
    [390, 844],
    [390, 365],
  ]) {
    await page.setViewportSize({ width, height });
    await show(page, writing);
    await page.locator("textarea").fill("3/4");
    assert(
      await page
        .locator("textarea")
        .evaluate(
          (el) =>
            el.getBoundingClientRect().bottom <=
            document.querySelector(".playActions").getBoundingClientRect().top,
        ),
    );
    assert(
      await page
        .locator(".playActions")
        .evaluate((el) =>
          [...el.querySelectorAll("button,a")].every(
            (btn) => btn.offsetHeight >= 44,
          ),
        ),
    );
  }
}

async function lineSpacing(page, engine) {
  let minimum = Infinity;
  for (const view of ["student", "results", "mark"]) {
    for (const [text, counts] of [
      ["(3/4)x = 24\n(4/3)(3/4)x = 24(4/3)", [1, 3]],
      ["3/4\n3/4", [1, 1]],
      ["(-3/4)x = 24\n[4/3](3/4)x = 24(4/3)\n3/4", [1, 3, 1]],
    ]) {
      await show(page, writing, view, text);
      if (view === "student") await page.locator("textarea").fill(text);
      await painted(page);
      const line = page.locator(
        view === "student"
          ? ".stepsPreview"
          : view === "mark"
            ? "dialog .answer .rubricText"
            : ".answer .rubricText",
      );
      const gaps = await line.evaluate((root, counts) => {
        const math = [...root.querySelectorAll("math")];
        const lines = counts.map((n) => {
          const parts = math.splice(0, n);
          if (parts.length !== n) throw Error("Missing fraction");
          const boxes = parts.flatMap((p) =>
            [...p.querySelectorAll("mo,mfrac,mn,mi")].map((el) =>
              el.getBoundingClientRect(),
            ),
          );
          return {
            top: Math.min(...boxes.map((b) => b.top)),
            bottom: Math.max(...boxes.map((b) => b.bottom)),
          };
        });
        return lines.slice(1).map((line, i) => line.top - lines[i].bottom);
      }, counts);
      minimum = Math.min(minimum, ...gaps);
      assert(minimum >= 4, view + " " + text + " gaps " + gaps);
    }
    const plain = "First line\nSecond line\n3/4";
    await show(page, writing, view, plain);
    if (view === "student") await page.locator("textarea").fill(plain);
    await painted(page);
    const delta = await page
      .locator(view === "student" ? ".stepsPreview" : ".answer .rubricText")
      .evaluate((root) => {
        const node = [...root.childNodes].find(
          (n) => n.nodeType === 3 && n.textContent.includes("First line"),
        );
        const getTop = (i) => {
          const r = document.createRange();
          r.setStart(node, i);
          r.setEnd(node, i + 1);
          return r.getBoundingClientRect().top;
        };
        return Math.abs(
          getTop(node.textContent.indexOf("Second line")) -
            getTop(0) -
            parseFloat(getComputedStyle(root).lineHeight),
        );
      });
    assert(delta < 1, view + " plain lines changed by " + delta);
  }
  console.log(engine, "minimum gap in pixels", minimum);
  for (const [width, height] of laptops) {
    await page.setViewportSize({ width, height });
    await show(page, writing);
    await page
      .locator("textarea")
      .fill("(3/4)x = 24\n(4/3)(3/4)x = 24(4/3)\nx = 32/1");
    await painted(page);
    await submitVisible(page, "three-line preview");
  }
}
async function mockSpeech(page) {
  await page.evaluate(() => {
    window.heard = [];
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        getVoices: () => [{ lang: "en-US", localService: true }],
        cancel() {},
        speak(u) {
          window.heard.push(u.text);
          u.onend();
        },
      },
    });
    window.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text;
      }
    };
  });
}
// Use the school's actual markup conversion, including its separate
// fraction nodes, then inspect what each Listen button sends to the OS.
async function spokenMath(page) {
  const require = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  );
  const { renderText } = require("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  await mockSpeech(page);
  const cases = [
    [
      "Which is greater, $-3/4$ or $-1/2$?",
      "Which is greater, negative three fourths or negative one half?",
    ],
    ["Solve $x = -3/4 + 1$.", "Solve x equals negative three fourths plus 1."],
    ["Solve $x - 3 = 5$.", "Solve x minus 3 equals 5."],
    ["$2x - 3 = 5$", "2 x minus 3 equals 5"],
    ["Solve $3/4 - 1/2$.", "Solve three fourths minus one half."],
    ["Work out $7 - -2$.", "Work out 7 minus negative 2."],
    ["Solve $-x = 4$.", "Solve negative x equals 4."],
    [
      "Solve $-(x + 2) = 3$.",
      "Solve negative open parenthesis x plus 2 close parenthesis equals 3.",
    ],
    ["$(x + 1) - 4$", "open parenthesis x plus 1 close parenthesis minus 4"],
    [
      "$(3/4 ÷ 1/8) - 2$",
      "open parenthesis three fourths divided by one eighth close parenthesis minus 2",
    ],
    [
      "Plot $(-1/2, 3)$ on the grid.",
      "Plot open parenthesis negative one half, 3 close parenthesis on the grid.",
    ],
    [
      "Solve $(x + 1)^2 = 9$.",
      "Solve open parenthesis x plus 1 close parenthesis squared equals 9.",
    ],
    ["$(3/4)^2$", "open parenthesis three fourths close parenthesis squared"],
    ["Is $3/4 > 1/2$?", "Is three fourths greater than one half?"],
    ["Is $2 < 3$?", "Is 2 less than 3?"],
    ["Walk $1 1/2$ miles.", "Walk 1 and one half miles."],
    ...[
      "Look at the chart - it shows sales.",
      "Who ran - Ana or Ben?",
      "He stopped -- then ran.",
      "-ing",
      "-less",
      "un-",
      "Part A - explain why.",
      "A 2-L bottle",
      "a 5-m rope",
      "the x-y plane",
      "The frog (a small amphibian) jumped.",
      "Choose the word [noun] that fits.",
      "A well-known 12-inch ruler.",
      "Use a 5-year-old example.",
    ].map((sentence) => [sentence, sentence]),
    ["___ - 3 = 5", "___ minus 3 equals 5"],
    ["□ - 4 = 6", "□ minus 4 equals 6"],
    ["? - 3 = 5", "? minus 3 equals 5"],
    ["5 apples - 2 apples", "5 apples minus 2 apples"],
    ["5 cm - 2 cm", "5 cm minus 2 cm"],
    ["45 min - 12 min", "45 min minus 12 min"],
    ["1/2 mile - 1/4 mile", "one half mile minus one fourth mile"],
    ["$(x - 1)$", "open parenthesis x minus 1 close parenthesis"],
    ["xy - 3/4", "xy minus three fourths"],
    ["ab - c", "ab minus c"],
    ["x₁ - x₂", "x₁ minus x₂"],
    ["x⁴ - 1", "x⁴ minus 1"],
    ["5! - 3!", "5! minus 3!"],
    ["\\(90° - 35°\\)", "90 degrees minus 35 degrees", "90° - 35°"],
    ["\\(|x| - 3\\)", "absolute value of x minus 3", "|x| - 3"],
    ["$\\sqrt{16}$", "square root of 16", "√16"],
    ["$6 * 7$", "6 times 7"],
    ["$x^n$", "x to the power of n"],
    ["$10^{-3}$", "10 to the power of negative 3", "10^-3"],
    ["$x−3 = −2$", "x minus 3 equals negative 2"],
  ];
  for (const [marked, want, text = marked.replaceAll("$", "")] of cases) {
    const item = choices({ a: text, b: text });
    // Plain and marked-up forms share a question so both choice speakers
    // are also tested independently from the stem.
    for (const stem of [text, marked]) {
      item.stem = stem;
      item.layout = {
        body: [["p", {}, ...renderText(stem)]],
        options: { a: renderText(text), b: renderText(marked) },
      };
      await show(page, item);
      const got = await page.evaluate(() => {
        window.heard = [];
        for (const label of ["question", "choice A", "choice B"])
          document
            .querySelector('[aria-label="Listen to ' + label + '"]')
            .click();
        return window.heard;
      });
      assert.deepEqual(
        got,
        [
          want + (/[.?!]$/.test(want) ? " " : ". ") + "Choose one answer",
          want,
          want,
        ],
        stem + " " + JSON.stringify(got),
      );
    }
  }
}

async function answerSpacing(page, engine) {
  const require = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  );
  const { renderText } = require("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  const pairs = [
    ["(4/3)x", "(3/4)x"],
    ["3/4", "4/3"],
    ["$(4/3)x$", "$(3/4)x$"],
    ["3/4", "1/2", true],
    ["1/2", "(1/4)", true],
  ];
  let min = Infinity;
  for (const view of ["results", "mark"]) {
    for (const [a, b, match] of pairs) {
      const item = match
        ? {
            ...matching,
            config: { targets: { a, b }, options: { x: "0.75", y: "0.5" } },
          }
        : choices({ a, b });
      if (!match)
        item.layout = {
          body: [["p", {}, item.stem]],
          options: { a: renderText(a), b: renderText(b) },
        };
      await show(
        page,
        item,
        view,
        match ? { a: "x", b: "y" } : ["a"],
        match ? {} : { solutions: { q: { answer: ["b"] } } },
      );
      const lines = page.locator(
        (view === "mark" ? "dialog " : "main ") +
          (match ? ".matchline" : ".answer"),
      );
      const gap = await lines.evaluateAll((els) => {
        const bounds = els.map((el) => {
          const rects = [...el.querySelectorAll("mo,mfrac,mn,mi")].map((n) =>
            n.getBoundingClientRect(),
          );
          if (!rects.length) throw Error("Expected rendered fraction");
          return [
            Math.min(...rects.map((r) => r.top)),
            Math.max(...rects.map((r) => r.bottom)),
          ];
        });
        return bounds[1][0] - bounds[0][1];
      });
      assert(gap >= 4, view + " " + a + " above " + b + " gap " + gap);
      min = Math.min(min, gap);
    }
    await show(page, choices({ a: "1", b: "2" }), view, ["a"], {
      solutions: { q: { answer: ["b"] } },
    });
    const normal = await page
      .locator((view === "mark" ? "dialog " : "main ") + ".answer")
      .evaluateAll(
        (lines) =>
          lines[1].getBoundingClientRect().top -
          lines[0].getBoundingClientRect().bottom,
      );
    assert.equal(
      normal,
      view === "mark" ? 13 : 0,
      "unchanged spacing for plain answers",
    );
  }
  console.log(engine, "smallest answer gap", min);
}

async function coordinateBrackets(page, engine) {
  const widths = [];
  for (const stem of [
    ...[
      "1/3",
      "2/3",
      "3/4",
      "5/6",
      "3/8",
      "5/8",
      "7/10",
      "1/2",
      "1/4",
      "2/5",
    ].map((f) => "Expand 2(x + " + f + ")."),
    "Expand 2(xy + 3/4).",
  ]) {
    await show(page, { ...short, stem });
    const pair = await page.locator("legend").evaluate((root) => {
      const frac = root.querySelector("mfrac").getBoundingClientRect();
      const em = parseFloat(getComputedStyle(root).fontSize);
      return [...root.querySelectorAll("mo")]
        .filter((el) => /^[()]$/.test(el.textContent))
        .map((el) => {
          const box = el.getBoundingClientRect();
          return {
            width: box.width,
            ratio: box.width / em,
            tall: box.top <= frac.top + 1 && box.bottom >= frac.bottom - 1,
          };
        });
    });
    assert.equal(pair.length, 2);
    for (const b of pair) {
      // WebKit's broken glyph has a visible seam but passes a height test.
      // A native parenthesis is about half an em, the broken one nearly an em.
      assert.ok(
        b.tall && b.ratio > 0.2 && b.ratio < 0.68,
        stem + " " + JSON.stringify(b),
      );
      widths.push(b.width);
    }
  }
  assert.ok(
    Math.max(...widths) - Math.min(...widths) < 2,
    "inconsistent widths " + widths,
  );
  console.log(
    engine,
    "round bracket widths",
    Math.min(...widths),
    Math.max(...widths),
  );

  await show(page, { ...short, stem: "Work out (√9 + 1/2)." });
  const root = page.locator("legend msqrt");
  assert.equal(await root.count(), 1);
  assert.equal(await root.textContent(), "9");
  assert.ok(
    (await root.boundingBox()).height <
      (await page.locator("legend mfrac").boundingBox()).height,
  );

  const comparison = "Which is bigger, 2(x + 1/2) or 3/4?";
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  for (const layout of [
    undefined,
    { body: [["p", {}, ...renderText(comparison)]] },
  ]) {
    await show(page, { ...short, stem: comparison, layout });
    const fonts = await page.locator("fieldset mfrac mn").evaluateAll((nodes) =>
      nodes.map((n) => {
        const s = getComputedStyle(n);
        return [s.fontFamily, s.fontSize, s.fontStyle, s.fontWeight].join("/");
      }),
    );
    assert.equal(fonts.length, 4);
    assert.equal(new Set(fonts).size, 1, fonts.join(", "));
  }
  for (const [text, n] of [
    ["Plot the point (1/2, 3/4).", 2],
    ["(-1/2, 3)", 2],
    ["(1,000 × 3/4)", 2],
    ["2(xy + 3/4)", 2],
    ["(√9 + 1/2)", 2],
    ["(x - 1/2)x", 2],
    ["The class (about 3/4 of the students) voted.", 0],
    ["A discount (of 1/2)", 0],
    ["(i.e., 3/4)", 0],
    ["(p. 3, 1/2)", 0],
  ]) {
    const item = choices({ a: text, b: "0" });
    await show(page, { ...item, stem: text });
    for (const selector of ["legend", ".richLabel"]) {
      const metrics = await page
        .locator(selector)
        .first()
        .evaluate((root) => {
          const marks = [...root.querySelectorAll("mo")].filter((el) =>
            /^[()]$/.test(el.textContent),
          );
          const fractions = [...root.querySelectorAll("mfrac")].map((el) =>
            el.getBoundingClientRect(),
          );
          const enclosing = marks.filter((el) => {
            const r = el.getBoundingClientRect();
            return fractions.every(
              (f) => r.top <= f.top + 1 && r.bottom >= f.bottom - 1,
            );
          });
          const letter = [...root.querySelectorAll("mi,mtext")].find(
            (el) => el.textContent === "x",
          );
          const sameType =
            letter &&
            [
              "fontSize",
              "fontStyle",
              "fontFamily",
              "fontWeight",
              "textTransform",
            ]
              .filter(
                (key) =>
                  getComputedStyle(letter)[key] !== getComputedStyle(root)[key],
              )
              .map((key) => [
                key,
                getComputedStyle(letter)[key],
                getComputedStyle(root)[key],
              ]);
          return { marks: marks.length, tall: enclosing.length, sameType };
        });
      assert.equal(metrics.marks, n, selector + " " + text);
      assert.equal(metrics.tall, n, selector + " " + text);
      if (text === "(x - 1/2)x") assert.deepEqual(metrics.sameType, []);
    }
  }
}
async function withheld(page) {
  const item = { id: "q", ...choices({ a: "2", b: "5" }) };
  for (const scoreRelease of ["complete", "manual", "immediate"]) {
    for (const maxAttempts of [2, 1]) {
      for (const mode of ["practice", "assessment"]) {
        if (
          mode === "assessment" &&
          (maxAttempts === 2 || scoreRelease === "immediate")
        )
          continue;
        await show(page, item, "student", null, {
          mode,
          scoreRelease,
          maxAttempts,
          items: [item, { ...item, id: "other" }],
          itemCount: 2,
        });
        const label = await page
          .locator(".playActions [type=submit]")
          .innerText();
        const immediate = scoreRelease === "immediate";
        assert.equal(
          label.trim(),
          immediate
            ? maxAttempts === 2
              ? "Check answer"
              : "Submit & next"
            : "Submit answer",
          [mode, scoreRelease, maxAttempts].join(" "),
        );
      }
    }
  }
  for (const attempts of [1, 2]) {
    await show(page, item, "student", null, {
      mode: "practice",
      scoreRelease: "manual",
      maxAttempts: attempts,
      items: [item, { ...writing, id: "w" }],
      itemCount: 2,
    });
    const label = await page.locator(".playActions [type=submit]").innerText();
    assert.equal(label.trim(), "Submit answer");
  }
  await show(page, item, "student", null, {
    mode: "practice",
    scoreRelease: "immediate",
    maxAttempts: 2,
  });
  assert.equal(
    (await page.locator(".playActions [type=submit]").innerText()).trim(),
    "Check answer",
  );
}

async function optionalWorking(page) {
  const item = { ...short, config: { ...short.config, allowWorking: true } };
  const working = "I split it in half.\n2/4 = 1/2";
  await show(page, short);
  assert.equal(await page.locator(".optionalWork").count(), 0);
  for (const size of [laptop, phone]) {
    await page.setViewportSize(size);
    await show(page, item);
    assert.equal(await page.locator(".optionalWork").count(), 1);
    await page.locator(".optionalWork summary").click();
    const steps = page.locator(".optionalWork textarea");
    assert.equal(await steps.evaluate((field) => field.required), false);
    await steps.fill(working);
    assert.equal(await page.locator(".stepsPreview mfrac").count(), 2);
    await page.getByRole("button", { name: "Type instead" }).click();
    await page.locator("input[name=number]").fill("1/2");
    await page.waitForFunction(() =>
      window.sent.some((r) => r.method === "PUT" && r.data.answer === "1/2"),
    );
    const draft = await page.evaluate(
      () => window.sent.filter((r) => r.method === "PUT").at(-1).data,
    );
    assert.deepEqual(draft, { answer: "1/2", working, version: 0 });
    await show(page, item, "student", null, {
      drafts: [{ ...draft, itemId: "q", version: 1 }],
    });
    assert.ok(await steps.isVisible());
    assert.equal(await steps.inputValue(), working);
    assert.equal(await page.locator("input[name=number]").inputValue(), "1/2");
    assert.equal(await page.locator(".stepsPreview mfrac").count(), 2);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.locator(".playActions button[type=submit]").click();
    const body = await page.evaluate(
      () => window.sent.find((r) => r.path.endsWith("/responses")).data,
    );
    assert.equal(body.working, working);
    assert.equal(body.answer, "1/2");
    for (const view of ["results", "mark"]) {
      await show(page, item, view, "1/2", { working });
      const review = page.locator(
        view === "mark" ? "dialog[open] .workReview" : "#main .workReview",
      );
      assert.equal(
        await review.locator("mfrac").count(),
        2,
        view + " " + size.width,
      );
      assert.match(await review.innerText(), /I split it in half/);
    }
  }
  await show(page, {
    ...matching,
    config: { ...matching.config, allowWorking: true },
  });
  await page.locator(".optionalWork summary").click();
  await page.locator(".optionalWork textarea").fill("I added.");
  const pairs = { a: "one", b: "two", c: "three" };
  for (const [name, value] of Object.entries(pairs))
    await page.locator("select[name=" + name + "]").selectOption(value);
  await page.locator(".playActions button[type=submit]").click();
  const pairBody = await page.evaluate(
    () => window.sent.find((r) => r.path.endsWith("/responses")).data,
  );
  assert.deepEqual(pairBody.answer, pairs);
  assert.equal(pairBody.working, "I added.");
  await show(page, item);
  await page.getByRole("button", { name: "Type instead" }).click();
  await page.locator("input[name=number]").fill("1/2");
  await page.locator(".playActions button[type=submit]").click();
  assert.ok(
    await page.evaluate(() =>
      window.sent.some(
        (r) => r.path.endsWith("/responses") && !("working" in r.data),
      ),
    ),
  );
}

// Measure the visible tall marks, not the padded math or paragraph boxes.
// Group expressions by their visual line so the wrapping is browser-driven.
async function questionSpacing(page, engine) {
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  const typed = "Work out:\n(1/2 + 3/4)\n(1/4 + 1/8)\n3/4 − 1/2";
  const story = (
    "Mia ran 3/4 of a mile on Monday, 1/2 of a mile on Tuesday, " +
    "(1/2 + 1/4) of a mile on Friday and 5/8 of a mile on Sunday, then walked " +
    "(3/4 + 1/8) of a mile home and rested for 1/4 of an hour. "
  ).repeat(3);
  const plain = "First line\nSecond line\n" + typed;
  const minima = {};
  async function check(selector, kind, explicit = false) {
    const info = await page
      .locator(selector)
      .first()
      .evaluate((root) => {
        const lines = [];
        for (const m of root.querySelectorAll("math:has(mfrac)")) {
          const bounds = [...m.querySelectorAll("mo,mi,mn,mfrac,msqrt")].map(
            (n) => n.getBoundingClientRect(),
          );
          const top = Math.min(...bounds.map((r) => r.top));
          const bottom = Math.max(...bounds.map((r) => r.bottom));
          const mid = (top + bottom) / 2;
          const last = lines.at(-1);
          if (last && Math.abs(mid - last.mid) < (bottom - top) / 2) {
            last.top = Math.min(top, last.top);
            last.bottom = Math.max(bottom, last.bottom);
          } else lines.push({ top, bottom, mid });
        }
        const gaps = lines.slice(1).map((l, i) => l.top - lines[i].bottom);
        const text = root.firstChild;
        let delta = null;
        if (
          text?.nodeType === Node.TEXT_NODE &&
          text.nodeValue.startsWith("First line")
        ) {
          const topAt = (i) => {
            const range = document.createRange();
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            return range.getBoundingClientRect().top;
          };
          delta =
            topAt(text.nodeValue.indexOf("Second line")) -
            topAt(0) -
            parseFloat(getComputedStyle(root).lineHeight);
        }
        return { gaps, delta };
      });
    const label =
      engine + " " + kind + " " + selector + " " + page.viewportSize().width;
    assert.ok(
      info.gaps.length >= (explicit ? 2 : 1),
      label + " expected multiple fraction lines",
    );
    const min = Math.min(...info.gaps);
    assert.ok(min >= 4, label + " gap " + min);
    if (explicit)
      assert.ok(
        info.delta != null && Math.abs(info.delta) < 1,
        label + " plain lines changed by " + info.delta,
      );
    minima[kind] = Math.min(minima[kind] ?? Infinity, min);
  }
  const item = { ...choices({ a: story, b: "1/2" }), stem: plain };
  const saved = {
    ...item,
    layout: {
      body: [["p", {}, ...renderText(plain)]],
      options: { a: renderText(story), b: renderText("1/2") },
    },
  };
  const reading = {
    title: "A week of running",
    text: (plain + "\n" + story).replace(/(\d)\/(\d)/g, "\\(\\frac{$1}{$2}\\)"),
  };
  for (const size of [laptop, phone]) {
    await page.setViewportSize(size);
    await show(page, saved);
    await check(".richQuestion p", "typed", true);
    await check(".richLabel", "choice");
    const equations = plain.replace(
      /\d\/\d/g,
      (f) => "$\\frac{" + f[0] + "}{" + f[2] + "}$",
    );
    const markup = renderText(equations);
    await show(page, {
      ...item,
      layout: {
        body: [["p", {}, ...markup]],
        options: { a: markup, b: ["0"] },
      },
    });
    await check(".richQuestion p", "markup", true);
    await check(".richLabel", "choice", true);
    await show(page, { ...item, stem: story });
    await check("legend", "wrapped");
    await check(".richLabel", "choice");
    await show(page, { ...item, passageId: "week" }, "student", null, {
      passages: { week: reading },
    });
    await check(".sharedReading p", "passage", true);
    await check("legend", "typed", true);
    await check(".richLabel", "choice");
    await show(page, { ...saved, passage: reading }, "teacher");
    await page.locator(".readingPreview summary").click();
    await check(".readingPreview p", "passage", true);
    await check(".richQuestion p", "typed", true);
    await check(".richLabel", "choice");
  }
  for (const [width, height] of laptops) {
    await page.setViewportSize({ width, height });
    await show(page, saved);
    await submitVisible(page, "fractions " + width + "x" + height);
    await show(page, { ...item, passageId: "week" }, "student", null, {
      passages: { week: reading },
    });
    await submitVisible(page, "reading fractions " + width + "x" + height);
  }
  console.log(engine, "minimum question gaps", JSON.stringify(minima));
}

// Exercise each control through the student player. Real authored layouts
// split dollar signs into separate text nodes, unlike unformatted questions.
async function checkReaders(page, item, want) {
  const heard = await page.evaluate(
    async (q) => {
      await window.present(q);
      return ["question", "choice A", "choice B"].map((label) => {
        window.heard = [];
        document
          .querySelector('[aria-label="Listen to ' + label + '"]')
          .click();
        return window.heard.join("").trim();
      });
    },
    { id: "q", subject: "Mathematics", ...item },
  );
  assert.deepEqual(
    heard,
    [
      want + (/[.?!]$/.test(want) ? " " : ". ") + "Choose one answer",
      want,
      want,
    ],
    item.stem + " " + JSON.stringify(heard),
  );
}

async function everydaySpeech(page) {
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  await mockSpeech(page);
  const rows = [
    ["Work out $12 - $5.", "Work out $ 12 minus $ 5."],
    ["Work out $12 − $5.", "Work out $ 12 minus $ 5."],
    ["$12-$5", "$ 12 minus $ 5"],
    ["She had $20 - $3.50 for lunch.", "She had $ 20 minus $ 3.50 for lunch."],
    ["Is −3 a whole number?", "Is negative 3 a whole number?"],
    ["Which is less, 4 or −6?", "Which is less, 4 or negative 6?"],
    ["What is the value of −3 + 5?", "What is the value of negative 3 plus 5?"],
    ["Add 4 to −9.", "Add 4 to negative 9."],
    ["Multiply by −1.", "Multiply by negative 1."],
    ["Start at −2", "Start at negative 2"],
    ["A number between 2 and −3.", "A number between 2 and negative 3."],
    [
      "It fell from 4 °C to −2 °C.",
      "It fell from 4 degrees C to negative 2 degrees C.",
    ],
    ["Find |-3|.", "Find absolute value of negative 3."],
    ...[
      "Part 2 - A train leaves at noon.",
      "Vitamin C - a guide.",
      "There were 5 cats - I counted.",
      "Question 4 - a hard one",
      "Step 1 - a bird lands.",
      "Team B - 3 wins",
      "Which is *not* a prime?",
      "Which word is **bold**?",
      "* Bring a pencil",
      "Price*",
      "In part (a) of the text",
      "Choose (a) or (b).",
      "The war (1914) began.",
      "See note [1].",
      "red | blue | green",
      "COVID-19",
      "Apollo-11",
      "MiG-29",
      "Catch-22",
      "Sonnet-18",
    ].map((text) => [text, text]),
    [
      "\\(P(A|B) = 0.4\\)",
      "P open parenthesis A | B close parenthesis equals 0.4",
    ],
    ["\\(\\{x | x > 3\\}\\)", "{ x | x greater than 3 }"],
    ["\\(3 | 12\\)", "3 | 12"],
    ["\\(|x|^2 - 1\\)", "absolute value of x squared minus 1"],
    ["\\(||x| - 3|\\)", "absolute value of absolute value of x minus 3"],
    ["\\(|x - |y||\\)", "absolute value of x minus absolute value of y"],
    ["||x| - 3|", "absolute value of absolute value of x minus 3"],
    ["|x - |y||", "absolute value of x minus absolute value of y"],
    ["|x|^2 - 1", "absolute value of x squared minus 1"],
    ["£5 - £2", "£5 minus £2"],
    ["€5 - €2", "€5 minus €2"],
    ["50¢ - 20¢", "50¢ minus 20¢"],
    ["12 - .5", "12 minus .5"],
    ["It fell to -$3.50.", "It fell to negative $ 3.50."],
    ["Evaluate 5-x when x = 2.", "Evaluate 5 minus x when x equals 2."],
    ["Simplify -ab.", "Simplify negative ab."],
    ["Find 7 – 3.", "Find 7 minus 3."],
    ["3 ⋅ 4", "3 times 4"],
    ["2(3)", "2 open parenthesis 3 close parenthesis"],
    ["f(x) = 3", "f open parenthesis x close parenthesis equals 3"],
    ["(2, 3)", "open parenthesis 2, 3 close parenthesis"],
    ["(−3) + 4", "open parenthesis negative 3 close parenthesis plus 4"],
    ["5 is greater than −3", "5 is greater than negative 3"],
  ];
  for (const [stem, want] of rows) {
    const item = { ...choices({ a: stem, b: stem }), stem };
    const parts = renderText(stem);
    await checkReaders(
      page,
      {
        ...item,
        layout: {
          body: [["p", {}, ...parts]],
          options: { a: parts, b: parts },
        },
      },
      want,
    );
    if (!stem.startsWith("\\(")) await checkReaders(page, item, want);
  }
}

async function slashContext(page) {
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockSpeech(page);
  const history =
    "After 9/11, airports changed. Guards now work 24/7, and shuttles run at 20 km/h. The odds were 50/50. In 1939/40 the winter was cold.";
  const rates =
    "A car goes 60 km/h. A runner goes 5 m/s. Parking costs $5/day.";
  const item = {
    ...choices({ a: history, b: history }),
    subject: "English",
    stem: history,
  };
  const passage = { title: "Travel", text: history };
  for (const teacher of [false, true]) {
    const selector = teacher ? ".readingPreview" : ".sharedReading";
    if (teacher) {
      await show(page, { ...item, passage }, "teacher");
      await page.locator(selector + " summary").click();
    } else {
      await show(page, { ...item, passageId: "travel" }, "student", null, {
        passages: { travel: passage },
      });
    }
    const copy = await page.locator(selector + " p").evaluate((p) => {
      const selection = getSelection();
      selection.selectAllChildren(p);
      const text = selection.toString();
      selection.removeAllRanges();
      return text;
    });
    assert.equal(copy, history);
  }
  for (const subject of [
    "English",
    "History",
    "Science",
    "Mathematics",
    "Math",
  ]) {
    for (const stem of subject.startsWith("Math")
      ? [rates]
      : [history, rates]) {
      const q = { ...choices({ a: stem, b: stem }), subject, stem };
      // Old stored questions already have auto-generated MathML even in English.
      const parts = renderText(stem);
      for (const layout of [
        null,
        { body: [["p", {}, ...parts]], options: { a: parts, b: parts } },
      ]) {
        await checkReaders(page, { ...q, layout }, stem.replace("$5", "$ 5"));
        const displayed = await page
          .locator(
            "fieldset legend:not(.visuallyHidden), .richQuestion p, .richLabel",
          )
          .allTextContents();
        assert.deepEqual(displayed, [stem, stem, stem]);
      }
    }
  }
  const explicit = "\\(\\frac{1}{2}\\)";
  for (const [subject, stem, count] of [
    ["Mathematics", "3/4 and 1 1/2 and 2(x + 1/2)", 3],
    ["English", "Read 9/11 and " + explicit, 1],
  ]) {
    const parts = renderText(stem);
    for (const layout of [
      null,
      { body: [["p", {}, ...parts]], options: { a: parts, b: parts } },
    ]) {
      await show(page, {
        ...choices({ a: stem, b: stem }),
        stem,
        subject,
        layout,
      });
      assert.equal(
        await page.locator("fieldset mfrac").count(),
        3 * count,
        stem,
      );
    }
  }
}

// Compare painted pixels, not just MathML box widths. WebKit could leave
// unused space inside the math box between the close bracket and the period.
async function bracketGaps(page, engine) {
  const { PNG } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("pngjs");
  await page.setViewportSize({ width: 1280, height: 900 });
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  assert.match(JSON.stringify(renderText("\\((100,200)\\)")), /"mo",\{\},","/);
  const widths = new Map();
  let worstSign = 0,
    worstEnd = 0;
  for (const stem of ["(1/2 + 1/4).", "(100 × 3/4).", "(1,000 × 3/4)."]) {
    const parts = renderText(stem);
    const item = {
      ...choices({ a: stem, b: stem }),
      stem,
      passageId: "week",
      layout: { body: [["p", {}, ...parts]], options: { b: parts } },
    };
    // Passages preserve literal slashes alongside explicitly marked math.
    const text = "\\(" + stem.slice(0, -1) + "\\).\n" + stem;
    await show(page, item, "student", null, {
      passages: { week: { title: "Math", text } },
    });
    const bounds = await page
      .locator(".richQuestion p, .richLabel, .sharedReading p")
      .evaluateAll((roots) => {
        const readings = [];
        for (const root of roots) {
          const math = root.querySelector("math");
          const op = [...math.querySelectorAll("mo")].find((el) =>
            ["+", "×"].includes(el.textContent),
          );
          const num = op.previousElementSibling;
          const rect = (el) => el.getBoundingClientRect().toJSON();
          readings.push({
            area: root.parentElement.className + " " + readings.length,
            number: num.textContent,
            font: getComputedStyle(num).fontFamily,
            tag: num.localName,
            op: rect(op),
            box: rect(math),
          });
          if (root.matches(".sharedReading p")) {
            const tail = root.lastChild;
            const range = document.createRange();
            const sign = tail.data.search(/[+×]/);
            range.setStart(tail, sign);
            range.setEnd(tail, sign + 1);
            const literalOp = rect(range);
            range.setStart(tail, tail.data.indexOf("("));
            range.setEnd(tail, tail.length);
            readings.push({ area: "literal", op: literalOp, box: rect(range) });
          }
        }
        return readings;
      });
    assert.equal(bounds.length, 5);
    const png = PNG.sync.read(await page.screenshot());
    const d = png.width / 1280;
    for (const { area, number, font, tag, op, box } of bounds) {
      // Find consecutive blank columns to either side of the sign, then
      // the last gap before the period. No other text follows on this line.
      const gaps = [];
      let prev;
      for (
        let x = Math.round(box.left * d);
        x < Math.min(png.width, (box.right + 20) * d);
        x++
      ) {
        for (
          let y = Math.ceil(box.top * d);
          y < Math.floor(box.bottom * d);
          y++
        ) {
          if (png.data[4 * (y * png.width + x)] >= 130) continue;
          if (x - prev > 1)
            gaps.push({ mid: (x + prev) / 2 / d, width: (x - prev - 1) / d });
          prev = x;
          break;
        }
      }
      const mid = (op.left + op.right) / 2;
      const left = gaps.filter((g) => g.mid < mid).at(-1)?.width;
      const right = gaps.find((g) => g.mid > mid)?.width;
      const end = gaps.at(-1)?.width;
      const label =
        area + " " + stem + " gaps " + [left, right, end].join(", ");
      assert.ok(left > 0 && right > 0 && end > 0, label);
      worstSign = Math.max(worstSign, Math.abs(left - right));
      assert.ok(Math.abs(left - right) <= 1.5, label);
      if (stem.includes("100 ")) widths.set(area, { font, end });
      if (stem.includes("1,000")) {
        const control = widths.get(area);
        worstEnd = Math.max(worstEnd, Math.abs(end - control.end));
        assert.ok(
          Math.abs(end - control.end) <= 1,
          label + " vs " + control.end,
        );
        assert.equal(font, control.font, label);
        if (area !== "literal") assert.equal(number, "1,000", label);
      }
      if (area !== "literal")
        assert.equal(tag, stem.includes("+") ? "mfrac" : "mn", label);
    }
  }
  await show(page, {
    ...choices({ a: "(1 1/2 + 1/4)", b: "(1/2 + 1/4)" }),
    stem: "(1 1/2 + 1/4)",
  });
  assert.equal(
    await page.locator("fieldset mtext").count(),
    2,
    "only mixed numbers keep their spaces",
  );
  console.log(
    engine,
    "maximum sign and punctuation differences (px)",
    worstSign,
    worstEnd,
  );
}

async function subjectSpeech(page) {
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  await mockSpeech(page);
  const unchanged = [
    "Read pages 4–6.",
    "Read lines 3–5 again.",
    "See Chapters 5–6.",
    "World War I (1914–1918) changed Europe.",
    "Lincoln (1809–1865) led the Union.",
    "For ages 5–7",
    "The baby is 2–3 weeks old.",
    "Mix 1–2 cups of sugar.",
    "The game ended 3–2.",
    "The 2019–20 season",
    "The 9–5 workday",
    "Heat it to 90–95 °C.",
    "Add 5–10 mL of acid.",
    "The pH is 6–8.",
    "Save $5–$10 a week.",
    "It costs $3–5.",
    "A 10%–15% tip",
    "The Na–Cl bond",
    "Room 12 - Ms Lee",
    "Chapter 9 - Dr. King",
    "Day 3 - PE and art",
    "World War II - 1939 to 1945",
    "Class 4B - 25 students",
    "Part (a) - 3 marks",
    "Ready? - 3 steps",
    "Great! - 5 stars",
    "Group 1 - Li, Na, K",
    "H2O - 2 parts hydrogen",
    "He was 12 - Jo was 9.",
    "There were 3 - Al, Bo and Jo.",
    "The shop opens 7 pm - 9 pm.",
    "Visiting hours are 2 pm - 4 pm.",
    "3-D shapes",
    "A 9-V battery",
    "Class 4-B won.",
    "The 5-a-side team",
    "Jean-Paul and J.-P. Sartre",
    "In the 1960s, many people marched.",
    "Jazz grew popular in the 1920s.",
    "She is in her 20s.",
    "How many 10s are in 60?",
    "Boeing 747s are large.",
    "Water is H2O.",
  ];
  const english = [
    "-s",
    "-es",
    "-ed",
    "-er",
    "-ly",
    "-en",
    "-al",
    "-y",
    "Add -ed to the verb walk.",
    "Words that end in -ly are often adverbs.",
    'The ending "-ed" shows the past.',
    "Change the -y to -i and add -es.",
    "The -ed ending.",
    "See pages 4-6.",
    "Ages 6 - 8",
    "Grades K-5",
  ];
  const products = [
    ["3|x|", "3 absolute value of x"],
    ["y = -2|x| + 3", "y equals negative 2 absolute value of x plus 3"],
    [
      "f(x) = 2|x - 3|",
      "f open parenthesis x close parenthesis equals 2 absolute value of x minus 3",
    ],
    ["|x||y|", "absolute value of x absolute value of y"],
  ];
  const maths = [
    ["Work out 3 -2.", "Work out 3 minus 2."],
    ["12 in − 5 in", "12 in minus 5 in"],
    [
      "There are 12 big dogs − 5 small dogs.",
      "There are 12 big dogs minus 5 small dogs.",
    ],
    ["ax + by − c = 0", "ax plus by minus c equals 0"],
    ["Work out price − 5.", "Work out price minus 5."],
    ["5--3", "5 minus negative 3"],
    ["Evaluate 3|x|.", "Evaluate 3 absolute value of x."],
    ["Evaluate \\(3|x|\\).", "Evaluate 3 absolute value of x."],
    ...products,
    ...products.map(([text, want]) => ["\\(" + text + "\\)", want]),
    ...[
      "6 in - 2 in",
      "5 ft. - 2 ft.",
      "6' - 2'",
      "5 red apples - 2 green apples",
      "total − tax",
      "five − two",
      "Work out sin x − cos x.",
      "If x − a is a factor",
    ].map((text) => [text, text.replace(/[-−]/, "minus")]),
    ["Work out 10⁻³.", "Work out 10 to the power of negative 3."],
    ["\\(5 + 1,000\\)", "5 plus 1,000"],
    ["\\(1,000\\)", "1,000"],
    ["\\(1{,}000 + 5\\)", "1,000 plus 5"],
    ["8–5 = 3", "8 minus 5 equals 3"],
    ["2x - 3 = 5", "2 x minus 3 equals 5"],
    ["Simplify -ab.", "Simplify negative ab."],
  ];
  for (const subject of ["English", "Mathematics"]) {
    for (const [stem, want] of [
      ...unchanged.map((text) => [
        text,
        text.replace(/\$(?=\d)/g, "$ ").replace("°C", "degrees C"),
      ]),
      ...(subject === "English" ? english.map((text) => [text, text]) : maths),
      ["The freezer is at -5 °C.", "The freezer is at negative 5 degrees C."],
      ["It fell to −$5.", "It fell to negative $ 5."],
      ["$12 - $5", "$ 12 minus $ 5"],
    ]) {
      const parts = renderText(stem, subject === "Mathematics");
      await checkReaders(
        page,
        {
          ...choices({ a: stem, b: stem }),
          stem,
          subject,
          layout: {
            body: [["p", {}, ...parts]],
            options: { a: parts, b: parts },
          },
        },
        want,
      );
    }
  }
}

const labels = createRequire(import.meta.url)("./math-subjects.json");

async function checkCourse(page, prepare, subject, math) {
  const stem = "Work out 3/4 + 1/2.";
  const item = { ...choices({ a: "3/4", b: "1/2" }), subject, stem };
  await show(page, { ...item, layout: prepare(item) });
  assert.equal(
    await page.locator("fieldset mfrac").count(),
    math ? 4 : 0,
    subject,
  );
  await show(page, { ...writing, subject, stem });
  assert.equal(
    await page.getByRole("button", { name: "Fraction", exact: true }).count(),
    math ? 1 : 0,
    subject,
  );
  assert.equal(
    await page.locator("legend mfrac").count(),
    math ? 2 : 0,
    subject,
  );
}
async function courseNames(page) {
  const load = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api");
  const { isMathSubject } = load.require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  const { prepare } = load.require(
    "../school-ts/src/math/index.ts",
    fileURLToPath(import.meta.url),
  );
  for (const [subjects, math] of [
    [labels.additional, true],
    [labels.other, false],
  ]) {
    for (const subject of subjects) {
      assert.equal(isMathSubject(subject), math, subject);
      await checkCourse(page, prepare, subject, math);
    }
  }
  await verifyReadings(page, [["a - b", "a minus b"]], labels.additional);
}

async function subjectFractions(page) {
  const req = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api");
  const load = (name) =>
    req.require(
      "../school-ts/src/" + name + ".ts",
      fileURLToPath(import.meta.url),
    );
  const { prepare, renderWidget } = load("math/index");
  const { unpack } = load("presentation");
  const { gzipSync } = await import("node:zlib");
  await mockSpeech(page);
  for (const subject of labels.original)
    await checkCourse(page, prepare, subject, true);
  const formula = "\\(\\frac{1}{2}\\)";
  const table = {
    kind: "table",
    caption: "Open 24/7",
    headers: ["After 9/11", "1939/40", formula],
    rowHeaders: true,
    rows: [["24/7", "9/11", formula]],
  };
  const explanation =
    "After 9/11, shops opened 24/7. Compare " + formula + " with $1/3$.";
  for (const subject of [
    "English",
    "History",
    "Social Studies",
    "Science",
    "Algebra 1",
  ]) {
    const math = subject === "Algebra 1";
    const item = {
      ...choices({ a: "First", b: "Second" }),
      stem: "Read the table.",
      subject,
      widgets: [table],
    };
    const layout = prepare(item);
    // Pre-fix authors stored simple dates and deliberate fractions as
    // identical MathML. Both are still present in the saved source.
    const old = { ...layout, body: [layout.body[0], renderWidget(table)] };
    const restored = unpack({
      subject,
      presentation: gzipSync(JSON.stringify(old)).toString("base64"),
      source_tables: [table],
    });
    assert.ok(!("source_tables" in restored));
    for (const saved of [layout, restored.layout]) {
      await show(page, { ...item, layout: saved });
      const rendered = page.locator("fieldset .richQuestion table");
      assert.equal(
        await rendered.locator("mfrac").count(),
        math ? 7 : 2,
        subject,
      );
      if (!math) {
        assert.deepEqual(
          await rendered.locator("caption,th,td").allTextContents(),
          ["Open 24/7", "After 9/11", "1939/40", "12", "24/7", "9/11", "12"],
        );
        const heard = await page.evaluate(() => {
          window.heard = [];
          document.querySelector('[aria-label="Listen to question"]').click();
          return window.heard.join("");
        });
        for (const part of ["Open 24/7", "After 9/11", "1939/40", "one half"])
          assert.ok(heard.includes(part), heard);
      }
      await show(page, { ...item, layout: saved }, "mark", ["a"], {
        solutions: { q: { explanation } },
      });
      const note = page.locator("dialog[open] .rubricText");
      assert.equal(await note.locator("mfrac").count(), math ? 4 : 2, subject);
      if (!math)
        assert.match(
          await note.textContent(),
          /^After 9\/11, shops opened 24\/7/,
        );
    }
    if (!math) {
      await show(page, { ...writing, subject });
      assert.equal(
        await page
          .getByRole("button", { name: "Fraction", exact: true })
          .count(),
        0,
        subject,
      );
    }
  }
  const rates = "5 L/min, 9 km/L, 10 N/m, 5 °C/min, $5/h";
  const item = {
    ...choices({ a: rates, b: "a/b, x/3, 3x/4" }),
    stem: rates,
    subject: "Mathematics",
  };
  await show(page, { ...item, layout: prepare(item) });
  assert.equal(
    await page.locator("fieldset .richQuestion").textContent(),
    rates,
  );
  assert.equal(
    await page.locator("fieldset .richLabel").first().textContent(),
    rates,
  );
  assert.equal(
    await page.locator("fieldset .richLabel").last().locator("mfrac").count(),
    3,
  );
}

async function longSumGaps(page, engine) {
  const { PNG } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("pngjs");
  const { renderText } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  const marked = (text) =>
    "\\(" + text.replace(/(\d+)\/(\d+)/g, "\\frac{$1}{$2}") + "\\)";
  const sums = [
    "(100 × 3/4)",
    "(1,000 × 3/4)",
    "(12,500 × 3/4)",
    "(100,000 × 1/2)",
    "(1/2 + 1/4 + 1/8 + 1/16)",
    "(1 1/2 + 2 1/4)",
  ];
  await page.setViewportSize({ width: 1280, height: 900 });
  const measurements = new Map();
  async function present(sum, explicit) {
    const formula = marked(sum) + ".";
    const stem = explicit ? formula : sum + ".";
    const item = {
      ...choices({ a: sum + ".", b: formula }),
      stem,
      passageId: "test",
      layout: {
        body: [["p", {}, ...renderText(stem)]],
        options: { b: renderText(formula) },
      },
    };
    await show(page, item, "student", null, {
      passages: { test: { title: "Sums", text: formula } },
    });
  }
  for (const sum of sums)
    for (const explicit of [false, true]) {
      await present(sum, explicit);
      const boxes = await page
        .locator(".sharedReading p, .richQuestion p, .richLabel")
        .evaluateAll((roots) =>
          roots.map((root) => {
            const close = [...root.querySelectorAll("mo")].findLast(
              (x) => x.textContent === ")",
            );
            const range = document.createRange();
            range.selectNodeContents(root.lastChild);
            return {
              fence: close.getBoundingClientRect().toJSON(),
              period: range.getBoundingClientRect().toJSON(),
            };
          }),
        );
      assert.equal(boxes.length, 4);
      const png = PNG.sync.read(await page.screenshot());
      const scale = png.width / 1280;
      for (const [i, { fence, period }] of boxes.entries()) {
        const area = ["passage", "stem " + explicit, "choice A", "choice B"][i];
        const label = area + " " + sum;
        assert.ok(
          period.left >= fence.left &&
            period.top < fence.bottom &&
            period.bottom > fence.top,
          label,
        );
        const ink = [];
        for (
          let x = Math.floor(fence.left * scale);
          x < Math.ceil(period.right * scale);
          x++
        ) {
          for (
            let y = Math.floor(fence.top * scale);
            y < Math.ceil(fence.bottom * scale);
            y++
          ) {
            if (png.data[(y * png.width + x) * 4] < 130) {
              ink.push(x);
              break;
            }
          }
        }
        const gap =
          Math.max(...ink.slice(1).map((x, j) => x - ink[j] - 1)) / scale;
        assert.ok(gap > 0, label + " unreadable period");
        if (!measurements.has(area)) measurements.set(area, []);
        measurements.get(area).push(gap);
      }
    }
  let maxDelta = 0;
  for (const [area, values] of measurements) {
    const spread = Math.max(...values) - Math.min(...values);
    assert.ok(spread <= 1, area + " gaps " + values.join(", "));
    maxDelta = Math.max(maxDelta, spread);
  }
  console.log(engine, "maximum punctuation gap variation (px)", maxDelta);
  await page.setViewportSize(phone);
  await present("(" + "1/2 + ".repeat(16) + "3/4)", false);
  const frames = page.locator(".equationScroll");
  assert.equal(await frames.count(), 4);
  for (const frame of await frames.all()) {
    const visible = await frame.evaluate((el) => {
      const rect = (n) => n.getBoundingClientRect();
      const [first, last] = [...el.querySelectorAll("mo")].filter((n) =>
        ["(", ")"].includes(n.textContent),
      );
      const canScroll =
        el.scrollWidth > el.clientWidth + 1 &&
        getComputedStyle(el).overflowX === "auto";
      el.scrollLeft = 0;
      const start = rect(first).left >= rect(el).left - 1;
      el.scrollLeft = el.scrollWidth;
      return (
        canScroll &&
        start &&
        rect(last).right <= rect(el).right + 1 &&
        document.documentElement.scrollWidth <= innerWidth
      );
    });
    assert.ok(
      visible,
      "the opening and closing brackets must both be reachable",
    );
  }
}

async function mathReading(page) {
  const rows = [
    // A. A number or letter, a dash, then a two-letter word
    ["There are 12 - we need 5 more.", "There are 12 - we need 5 more."],
    ["The bus holds 40 - it is full.", "The bus holds 40 - it is full."],
    ["Ben has $20 - he spends $5.", "Ben has $ 20 - he spends $ 5."],
    ["It is 5 km - or 3 miles.", "It is 5 km - or 3 miles."],
    ["It took 45 min - my best.", "It took 45 min - my best."],
    ["Speed is 5 m/s - on average.", "Speed is 5 m/s - on average."],
    ["Take 3/4 - or 0.75.", "Take three fourths - or 0.75."],
    ["Solve for x - it is less than 5.", "Solve for x - it is less than 5."],
    ["The mean is 5 - we know that.", "The mean is 5 - we know that."],
    ["Rule 2 - no calculators", "Rule 2 - no calculators"],
    ["Step 1 - go to the shop.", "Step 1 - go to the shop."],
    ["Row 3 - on the left", "Row 3 - on the left"],
    ["Pay $5 - no more.", "Pay $ 5 - no more."],
    // B. Hyphenated measures and phrases
    ["A 10-km race starts at noon.", "A 10-km race starts at noon."],
    ["A 6-ft ladder leans on a wall.", "A 6-ft ladder leans on a wall."],
    ["A 5-kg bag of rice", "A 5-kg bag of rice"],
    ["A 12-in ruler", "A 12-in ruler"],
    ["An 8-oz cup", "An 8-oz cup"],
    ["A 2-lb bag", "A 2-lb bag"],
    ["A 2-hr film", "A 2-hr film"],
    ["A 10-yd dash", "A 10-yd dash"],
    ["A 3-mi walk", "A 3-mi walk"],
    ["A 4-mm gap", "A 4-mm gap"],
    ["Draw a 6-cm line.", "Draw a 6-cm line."],
    ["A 5-pt question", "A 5-pt question"],
    ["A 20-ft by 30-ft room", "A 20-ft by 30-ft room"],
    ["A 2-to-1 ratio", "A 2-to-1 ratio"],
    ["A 3-by-5 card", "A 3-by-5 card"],
    ["A 3-in-1 tool", "A 3-in-1 tool"],
    ["1-to-1", "1-to-1"],
    ["A 1-on-1 lesson", "A 1-on-1 lesson"],
    ["A 3-in-a-row game", "A 3-in-a-row game"],
    ["A 100-m race", "A 100-m race"],
    ["A 30-min film", "A 30-min film"],
    // C. Marked-up lists, points and thousands
    ["\\((3, 120)\\)", "open parenthesis 3, 120 close parenthesis"],
    ["\\((3,120)\\)", "open parenthesis 3, 120 close parenthesis"],
    ["\\(5, 100, 200\\)", "5, 100, 200"],
    ["\\(\\{1, 100\\}\\)", "{ 1, 100 }"],
    ["The range \\([0, 100]\\)", "The range open bracket 0, 100 close bracket"],
    ["\\(f(2, 100)\\)", "f open parenthesis 2, 100 close parenthesis"],
    ["\\(0, 250, 500\\)", "0, 250, 500"],
    ["\\(1,000\\)", "1,000"],
    ["\\(1{,}000\\)", "1,000"],
    ["\\(12,500\\)", "12,500"],
    ["\\(1,000,000\\)", "1,000,000"],
    ["\\(25,000 \\times 2\\)", "25,000 times 2"],
    ["\\((1,000)\\)", "open parenthesis 1,000 close parenthesis"],
    ["\\((1,000, 2,000)\\)", "open parenthesis 1,000, 2,000 close parenthesis"],
    [
      "\\((1,000 + 500)\\)",
      "open parenthesis 1,000 plus 500 close parenthesis",
    ],
    ["\\(x = 1,250\\)", "x equals 1,250"],
    ["\\(1,250\\)", "1,250"],
    ["\\(\\$1,500\\)", "$ 1,500"],
    ["\\(5,100,200\\)", "5,100,200"],
    ["\\(1,000, 2,000, 3,000\\)", "1,000, 2,000, 3,000"],
    ["\\((12,500 + 3)\\)", "open parenthesis 12,500 plus 3 close parenthesis"],
    ["\\((2, 1{,}500)\\)", "open parenthesis 2, 1,500 close parenthesis"],
    ["\\(\\{100, 200\\}\\)", "{ 100, 200 }"],
    ["\\(10,050\\)", "10,050"],
    // D. Labels and stars
    ["Table 1 - x and y values", "Table 1 - x and y values"],
    ["Figure 2 - f and g", "Figure 2 - f and g"],
    ["Problem 7 - (2 marks)", "Problem 7 - (2 marks)"],
    ["Quiz 3 - [5 marks]", "Quiz 3 - [5 marks]"],
    ["Section 2 - (a) and (b)", "Section 2 - (a) and (b)"],
    ["Problem 6 - (hard)", "Problem 6 - (hard)"],
    ["Choose 2* or 3*.", "Choose 2* or 3*."],
    ["Rated 4.5* by 20 people.", "Rated 4.5* by 20 people."],
    ["\\(x\\)* is a star", "x * is a star"],
    ["3 * 4", "3 times 4"],
    ["2* x", "2 times x"],
    ["The answer (b) - 2 points", "The answer (b) - 2 points"],
    ["K-2", "K-2"],
    // E. Letter sums and other real subtraction
    ["a - b", "a minus b"],
    ["Work out a - b.", "Work out a minus b."],
    ["If a - b = 4, find a.", "If a minus b equals 4, find a."],
    ["a-b", "a minus b"],
    ["a−b", "a minus b"],
    ["a - 5", "a minus 5"],
    ["a-5", "a minus 5"],
    ["5a - 3", "5 a minus 3"],
    ["2a - 3b", "2 a minus 3 b"],
    [
      "(a - b)(a + b)",
      "open parenthesis a minus b close parenthesis open parenthesis a plus b close parenthesis",
    ],
    ["|a - b|", "absolute value of a minus b"],
    ["|a|", "absolute value of a"],
    ["|a| + |b|", "absolute value of a plus absolute value of b"],
    ["a * b", "a times b"],
    ["AB - CD", "AB minus CD"],
    ["AB - 3", "AB minus 3"],
    ["BC = AB - 2", "BC equals AB minus 2"],
    ["I - J", "I minus J"],
    ["(5) - (3)", "(5) minus (3)"],
    ["(5)-(3)", "(5) minus (3)"],
    ["(x) - (y)", "(x) minus (y)"],
    ["√(9) - 2", "square root of (9) minus 2"],
    ["x-y-z", "x minus y minus z"],
    ["Work out AB - 3.", "Work out AB minus 3."],
    ["3 h - 45 min", "3 h minus 45 min"],
    ["$5 million - $2 million", "$ 5 million minus $ 2 million"],
    ["1/2 cup - 1/4 cup", "one half cup minus one fourth cup"],
    ["5 dozen - 2", "5 dozen minus 2"],
    ["A dog - a big one - barked.", "A dog - a big one - barked."],
    ["I - like you - was late.", "I - like you - was late."],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
  // The previous server saved the same nodes for both strings.
  const oldParts = [
    [
      "math",
      {},
      ["mrow", {}, ["mn", {}, "1"], ["mo", {}, ","], ["mn", {}, "250"]],
    ],
  ];
  for (const [stem, want] of [
    ["\\(1,250\\)", "1,250"],
    ["\\(1, 250\\)", "1, 250"],
  ]) {
    await checkReaders(
      page,
      {
        ...choices({ a: stem, b: stem }),
        stem,
        layout: {
          body: [["p", {}, ...oldParts]],
          options: { a: oldParts, b: oldParts },
        },
      },
      want,
    );
  }
}

async function verifyReadings(page, rows, subjects) {
  const { renderText, isMathSubject } = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api").require(
    "../school-ts/src/math/latex.ts",
    fileURLToPath(import.meta.url),
  );
  await mockSpeech(page);
  for (const subject of subjects) {
    for (const [stem, want] of rows) {
      const parts = renderText(stem, isMathSubject(subject));
      await checkReaders(
        page,
        {
          ...choices({ a: stem, b: stem }),
          stem,
          subject,
          layout: {
            body: [["p", {}, ...parts]],
            options: { a: parts, b: parts },
          },
        },
        want,
      );
    }
  }
}

async function otherReading(page) {
  const rows = [
    // F. Subtraction and negatives
    ["What is 45 - 18?", "What is 45 minus 18?"],
    ["What is 45 − 18?", "What is 45 minus 18?"],
    ["What is 20 − 5 g?", "What is 20 minus 5 g?"],
    ["Work out 40 - 25.", "Work out 40 minus 25."],
    ["Subtract 12 - 7.", "Subtract 12 minus 7."],
    ["F = 10 − 4 = 6 N", "F equals 10 minus 4 equals 6 N"],
    ["Net force = 10 - 4 N", "Net force equals 10 minus 4 N"],
    ["25 - 18 = 7 degrees", "25 minus 18 equals 7 degrees"],
    ["Profit = 500 − 300", "Profit equals 500 minus 300"],
    ["ΔT = 30 − 20", "ΔT equals 30 minus 20"],
    ["100-37=63", "100 minus 37 equals 63"],
    [
      "The change is 25 °C − 18 °C.",
      "The change is 25 degrees C minus 18 degrees C.",
    ],
    ["5 m − 200 cm", "5 m minus 200 cm"],
    ["50% − 20%", "50% minus 20%"],
    ["The charge is (−1).", "The charge is (negative 1)."],
    ["5 + (-3)", "5 plus (negative 3)"],
    ["x=-4", "x equals negative 4"],
    ["Plot (-2, 5).", "Plot (negative 2, 5)."],
    ["[-3, 4]", "[negative 3, 4]"],
    ["|−7|", "|negative 7|"],
    ["1.6 × 10^-19", "1.6 times 10 to the power of negative 19"],
    ["It was -5 °C.", "It was negative 5 degrees C."],
    ["$20 − $5", "$ 20 minus $ 5"],
    ["Compute 8.5 - 3.", "Compute 8.5 minus 3."],
    ["Read pages 8-9. Find 7 - 2.", "Read pages 8-9. Find 7 minus 2."],
    [
      "The score was 5 - 3. Check 1+2=3.",
      "The score was 5 - 3. Check 1 plus 2 equals 3.",
    ],
    // G. Ranges, scores and names (must stay as typed)
    ["Grades 6 - 8", "Grades 6 - 8"],
    ["Read pages 4-6.", "Read pages 4-6."],
    ["Read pages 4–6.", "Read pages 4–6."],
    ["The Reds won 5 - 3.", "The Reds won 5 - 3."],
    ["5-6 minutes", "5-6 minutes"],
    ["The shop opens 7 pm - 9 pm.", "The shop opens 7 pm - 9 pm."],
    ["20 - 25 people", "20 - 25 people"],
    ["10:30 - 11:15", "10:30 - 11:15"],
    ["2010-2020", "2010-2020"],
    ["1914–1918", "1914–1918"],
    ["Call 555-0199.", "Call 555-0199."],
    ["COVID-19", "COVID-19"],
    ["Carbon-14", "Carbon-14"],
    ["K-2", "K-2"],
    ["A 10-km race", "A 10-km race"],
    ["A 3-by-5 card", "A 3-by-5 card"],
    ["9/11", "9/11"],
    ["We had 12 - we need 5 more.", "We had 12 - we need 5 more."],
    ["A charge of 2−", "A charge of 2−"],
    ["Step 2 - 5 minutes", "Step 2 - 5 minutes"],
  ];
  await verifyReadings(page, rows, ["English", "Science"]);
}

async function labelsAndLists(page) {
  const rows = [
    // A. Letters in a list
    ["Complete parts a-d.", "Complete parts a-d."],
    ["Do parts a-c.", "Do parts a-c."],
    ["Answer questions a-f.", "Answer questions a-f."],
    ["Put the words in a-z order.", "Put the words in a-z order."],
    ["Points a-e are on the line.", "Points a-e are on the line."],
    ["Lines k-m are parallel.", "Lines k-m are parallel."],
    ["parts (a)-(c)", "parts (a)-(c)"],
    ["Complete (a)-(d).", "Complete (a)-(d)."],
    // B. A label at the start
    ["A - 5 cm", "A - 5 cm"],
    ["C - 3 apples", "C - 3 apples"],
    ["TV - 5 hours", "TV - 5 hours"],
    ["US - 50 states", "US - 50 states"],
    ["TV – 5 hours", "TV – 5 hours"],
    ["(a) - 5 cm", "(a) - 5 cm"],
    ["(b) - 12", "(b) - 12"],
    ["Part (a) – 3 marks", "Part (a) – 3 marks"],
    // C. x-y phrases
    ["Draw an x-y grid.", "Draw an x-y grid."],
    ["Use the x-y axes.", "Use the x-y axes."],
    ["the x-y coordinates", "the x-y coordinates"],
    ["x - y plane", "x - y plane"],
    ["Draw x - y axes.", "Draw x - y axes."],
    // D. Headings, with either dash
    ["Graph 3 - y against x", "Graph 3 - y against x"],
    ["Set 4 - xy tables", "Set 4 - xy tables"],
    ["Test 2 - x and y", "Test 2 - x and y"],
    ["Table 1 – x and y values", "Table 1 – x and y values"],
    ["Step 2 – 5 minutes", "Step 2 – 5 minutes"],
    [
      "Problem 9 – 24 students ride 2 buses.",
      "Problem 9 – 24 students ride 2 buses.",
    ],
    ["Lesson 8 – x marks the spot", "Lesson 8 – x marks the spot"],
    ["Topic 2 - x and y values", "Topic 2 - x and y values"],
    ["Station 3 - (hard)", "Station 3 - (hard)"],
    // E. Letters joined by a hyphen, and stars
    ["the n-th term", "the n-th term"],
    ["a 4-x-4 grid", "a 4-x-4 grid"],
    ["A-B-C-D", "A-B-C-D"],
    ["Write a *5* here.", "Write a *5* here."],
    ["This is a *4* in the box.", "This is a *4* in the box."],
    ["Items 2a - 2c", "Items 2 a - 2 c"],
    ["M*A*S*H", "M*A*S*H"],
    ["Round 3a – 5 minutes", "Round 3 a – 5 minutes"],
    ["A - B", "A minus B"],
    ["A*B", "A times B"],
    ["V - E + F = 2", "V minus E plus F equals 2"],
    // G. Real sums that must stay right
    ["Find a - b.", "Find a minus b."],
    ["c = a - b", "c equals a minus b"],
    ["AB = 5, BC = AB - 2", "AB equals 5, BC equals AB minus 2"],
    ["Solve a - 7 = 10.", "Solve a minus 7 equals 10."],
    ["45 – 18", "45 minus 18"],
    ["Solve x – 3 = 5.", "Solve x minus 3 equals 5."],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
}

async function proseArithmetic(page) {
  const rows = [
    // H. Sums
    ["What is 100 - 20 - 5?", "What is 100 minus 20 minus 5?"],
    ["Work out 180 - 90 - 45.", "Work out 180 minus 90 minus 45."],
    ["What is 45-18?", "What is 45 minus 18?"],
    ["Work out 45-18.", "Work out 45 minus 18."],
    ["What is -5 - 3?", "What is negative 5 minus 3?"],
    ["Work out (45 - 18).", "Work out (45 minus 18)."],
    ["Subtract: 45 - 18", "Subtract: 45 minus 18"],
    ["What's 45 - 18?", "What's 45 minus 18?"],
    ["How much is 45 - 18?", "How much is 45 minus 18?"],
    ["Solve 45 - 18.", "Solve 45 minus 18."],
    ["What is the value of 45 - 18?", "What is the value of 45 minus 18?"],
    ["What is the answer to 45 - 18?", "What is the answer to 45 minus 18?"],
    [
      "Estimate the difference: 95-21-3 cm.",
      "Estimate the difference: 95 minus 21 minus 3 cm.",
    ],
    ["On pages 4-6, solve 7-2.", "On pages 4-6, solve 7 minus 2."],
    // I. Negative numbers
    ["x>-3", "x greater than negative 3"],
    ["T<-5 °C", "T less than negative 5 degrees C"],
    ["x≤-4", "x less than or equal to negative 4"],
    ["{-3, 4}", "{negative 3, 4}"],
    ['It was "-5" outside.', 'It was "negative 5" outside.'],
    ["It was “-5” outside.", "It was “negative 5” outside."],
    ["Kelvin − 273", "Kelvin minus 273"],
    // J. Must stay right
    ["Read pages 4-6.", "Read pages 4-6."],
    ["The Reds won 5 - 3.", "The Reds won 5 - 3."],
    ["Find 3 - 5 examples.", "Find 3 - 5 examples."],
    ["COVID-19 began in 2019.", "COVID-19 began in 2019."],
    ["Pages 10 - 12", "Pages 10 - 12"],
  ];
  await verifyReadings(page, rows, ["English", "Science"]);
}

async function bracketedThousands(page) {
  const rows = [
    // F. Commas inside brackets
    [
      "\\(3 \\times (2,500 + 1,250)\\)",
      "3 times open parenthesis 2,500 plus 1,250 close parenthesis",
    ],
    [
      "\\((8,000 - 1,250)\\)",
      "open parenthesis 8,000 minus 1,250 close parenthesis",
    ],
    [
      "\\((4 \\times 1,250)\\)",
      "open parenthesis 4 times 1,250 close parenthesis",
    ],
    ["\\((x - 1,250)\\)", "open parenthesis x minus 1,250 close parenthesis"],
    ["\\((3,120)\\)", "open parenthesis 3, 120 close parenthesis"],
    ["\\(\\{1,100\\}\\)", "{ 1, 100 }"],
    [
      "\\((8,250 - 1,250)\\)",
      "open parenthesis 8,250 minus 1,250 close parenthesis",
    ],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
  // main stored every comma as a separate operator, even inside numbers.
  const stem = "\\(12,500 + 3\\)";
  const old = [
    [
      "math",
      {},
      [
        "mrow",
        {},
        ["mn", {}, "12"],
        ["mo", {}, ","],
        ["mn", {}, "500"],
        ["mo", {}, "+"],
        ["mn", {}, "3"],
      ],
    ],
  ];
  await checkReaders(
    page,
    {
      ...choices({ a: stem, b: stem }),
      stem,
      layout: { body: [["p", {}, ...old]], options: { a: old, b: old } },
    },
    "12,500 plus 3",
  );

  const load = createRequire(
    new URL("../school-ts/package.json", import.meta.url),
  )("tsx/cjs/api");
  const { unpack } = load.require(
    "../school-ts/src/presentation.ts",
    fileURLToPath(import.meta.url),
  );
  const { renderWidget } = load.require(
    "../school-ts/src/math/index.ts",
    fileURLToPath(import.meta.url),
  );
  const { gzipSync } = await import("node:zlib");
  const quantity = "\\(1,250\\)";
  const table = {
    kind: "table",
    caption: quantity,
    headers: [quantity],
    rows: [[quantity]],
  };
  const current = renderWidget(table);
  const previous = JSON.parse(
    JSON.stringify(current, (_k, n) => {
      if (n?.[0] === "mn" && n[2] === "1,250")
        return [
          "mrow",
          {},
          ["mn", {}, "1"],
          ["mo", {}, ","],
          ["mn", {}, "250"],
        ];
      return n;
    }),
  );
  assert.notDeepEqual(previous, current);
  for (const subject of ["Mathematics", "English"]) {
    const saved = unpack({
      subject,
      presentation: gzipSync(
        JSON.stringify({ body: [["p", {}, "Read the table."], previous] }),
      ).toString("base64"),
      source_tables: [table],
    });
    assert.ok(!("source_tables" in saved));
    assert.deepEqual(saved.layout.body[1], current);
    await show(page, {
      ...choices({ a: "Yes", b: "No" }),
      stem: "Read the table.",
      ...saved,
    });
    const heard = await page.evaluate(() => {
      window.heard = [];
      document.querySelector('[aria-label="Listen to question"]').click();
      return window.heard.join("");
    });
    assert.equal(heard.match(/1,250/g)?.length, 3, heard);
  }
}

async function ordinarySubtraction(page) {
  const rows = [
    ["Is 5 - 3 equal to 2?", "Is 5 minus 3 equal to 2?"],
    ["Is 9 - 4 odd?", "Is 9 minus 4 odd?"],
    ["Does 9 - 4 equal 5?", "Does 9 minus 4 equal 5?"],
    ["Add 12 - 5 to 3.", "Add 12 minus 5 to 3."],
    ["Write 12 - 5 in words.", "Write 12 minus 5 in words."],
    ["Show 8 - 3 on a number line.", "Show 8 minus 3 on a number line."],
    ["Multiply 9 - 4 by 2.", "Multiply 9 minus 4 by 2."],
    ["Compare 9 - 4 and 8 - 2.", "Compare 9 minus 4 and 8 minus 2."],
    [
      "If 10 - 4 is 6, what is 10 - 6?",
      "If 10 minus 4 is 6, what is 10 minus 6?",
    ],
    [
      "Round 48 - 19 to the nearest ten.",
      "Round 48 minus 19 to the nearest ten.",
    ],
    ["Subtract 3 from x - y.", "Subtract 3 from x minus y."],
    ["Use x - y to find the answer.", "Use x minus y to find the answer."],
    ["Topic 2 - x and y values", "Topic 2 - x and y values"],
    ["Station 3 - (hard)", "Station 3 - (hard)"],
    ["Complete parts a-d.", "Complete parts a-d."],
    [
      "Problem 9 - 24 students ride 2 buses.",
      "Problem 9 - 24 students ride 2 buses.",
    ],
    ["Find a - b.", "Find a minus b."],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
}

async function equationHeadings(page) {
  const rows = [
    ["Example 1 - x + 3 = 7", "Example 1 - x plus 3 equals 7"],
    ["Question 2 - 6 × 7", "Question 2 - 6 times 7"],
    ["Step 2 - 2x = 8", "Step 2 - 2 x equals 8"],
    ["Lesson 5 - y = mx + b", "Lesson 5 - y equals mx plus b"],
    ["Table 1 - y = 2x + 1", "Table 1 - y equals 2 x plus 1"],
    ["Figure 3 - x < 5", "Figure 3 - x less than 5"],
    ["Part (a) - x + 2 = 5", "Part (a) - x plus 2 equals 5"],
    ["Example 1 – x + 3 = 7", "Example 1 – x plus 3 equals 7"],
    [
      "Use a-d to show that 2 + 3 = 5.",
      "Use a-d to show that 2 plus 3 equals 5.",
    ],
    [
      "Complete parts a-c, then check that x = 5.",
      "Complete parts a-c, then check that x equals 5.",
    ],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
}

async function explainedArithmetic(page) {
  const rows = [
    ["What is 45 - 18 in words?", "What is 45 minus 18 in words?"],
    ["What is 45 - 18 grams?", "What is 45 minus 18 grams?"],
    ["What is 45 - 18 g of salt?", "What is 45 minus 18 g of salt?"],
    ["What is 45 - 18, in grams?", "What is 45 minus 18, in grams?"],
    ["Work out 45 - 18 and explain.", "Work out 45 minus 18 and explain."],
    ["Work out 45 - 18, then add 5.", "Work out 45 minus 18, then add 5."],
    [
      "Work out 45 - 18 using a number line.",
      "Work out 45 minus 18 using a number line.",
    ],
    [
      "Calculate 45 - 18 and give your answer in grams.",
      "Calculate 45 minus 18 and give your answer in grams.",
    ],
    [
      "Find 20 - 8 and write the answer.",
      "Find 20 minus 8 and write the answer.",
    ],
    ["Find 45 - 18 J.", "Find 45 minus 18 J."],
    [
      "What is 45 - 18 and what is 20 - 5?",
      "What is 45 minus 18 and what is 20 minus 5?",
    ],
    ["What is 45-18 in words?", "What is 45 minus 18 in words?"],
    ["Is 5 - 3 equal to 2?", "Is 5 minus 3 equal to 2?"],
    ["Does 9 - 4 equal 5?", "Does 9 minus 4 equal 5?"],
    ["12 - 5 is 7.", "12 minus 5 is 7."],
    ["Multiply 9 - 4 by 2.", "Multiply 9 minus 4 by 2."],
    ["Write 12 - 5 in words.", "Write 12 minus 5 in words."],
    ["Find 3 - 5 examples.", "Find 3 - 5 examples."],
    ["Read pages 4-6.", "Read pages 4-6."],
    ["The Reds won 5 - 3.", "The Reds won 5 - 3."],
    ["Solve 2 - 3 problems.", "Solve 2 - 3 problems."],
    ["Write 3 - 5 sentences.", "Write 3 - 5 sentences."],
    ["Use 2 - 3 facts.", "Use 2 - 3 facts."],
    ["The ratio is 3 - 1.", "The ratio is 3 - 1."],
  ];
  await verifyReadings(page, rows, ["Science", "English"]);
}

async function arithmeticContexts(page) {
  const rows = [
    ["What is 45 - 18 plus 5?", "What is 45 minus 18 plus 5?"],
    ["What is 45 - 18 times 2?", "What is 45 minus 18 times 2?"],
    ["What is 45 - 18 divided by 3?", "What is 45 minus 18 divided by 3?"],
    ["What is 20 - 8 minus 2?", "What is 20 minus 8 minus 2?"],
    [
      "What is 45 - 18 rounded to the nearest ten?",
      "What is 45 minus 18 rounded to the nearest ten?",
    ],
    [
      "What is 45 - 18 written as a decimal?",
      "What is 45 minus 18 written as a decimal?",
    ],
    ["Work out 45 - 18 first.", "Work out 45 minus 18 first."],
    [
      "Work out 45 - 18 without a calculator.",
      "Work out 45 minus 18 without a calculator.",
    ],
    [
      "Calculate 45 - 18 correct to one decimal place.",
      "Calculate 45 minus 18 correct to one decimal place.",
    ],
    [
      "Calculate 7.5 - 2.5 for each trial.",
      "Calculate 7.5 minus 2.5 for each trial.",
    ],
    [
      "To find the change in mass, calculate 45 - 18 before you round.",
      "To find the change in mass, calculate 45 minus 18 before you round.",
    ],
    [
      "Evaluate the expression 45 - 18.",
      "Evaluate the expression 45 minus 18.",
    ],
    [
      "Simplify the expression 9 - 4 - 2.",
      "Simplify the expression 9 minus 4 minus 2.",
    ],
    [
      "Which expression is equal to 12 - 5?",
      "Which expression is equal to 12 minus 5?",
    ],
    ["What is the opposite of 5 - 3?", "What is the opposite of 5 minus 3?"],
    ["What is half of 20 - 8?", "What is half of 20 minus 8?"],
    ["The answer to 12 - 5 is not 8.", "The answer to 12 minus 5 is not 8."],
    [
      "Speed is found by dividing 100 - 20 by 4.",
      "Speed is found by dividing 100 minus 20 by 4.",
    ],
    [
      "Is 45 - 18 the same as 18 - 45?",
      "Is 45 minus 18 the same as 18 minus 45?",
    ],
    ["Compare 9 - 4 and 8 - 2.", "Compare 9 minus 4 and 8 minus 2."],
    ["Add 5 - 10 mL of water.", "Add 5 - 10 mL of water."],
    ["Use 5 - 10 mL of water.", "Use 5 - 10 mL of water."],
    ["Add 2 - 3 grams of salt.", "Add 2 - 3 grams of salt."],
    ["Check 5 - 10 cm of the stem.", "Check 5 - 10 cm of the stem."],
    ["Draw 2 - 3 cm of the line.", "Draw 2 - 3 cm of the line."],
    ["Find 5 - 10 g of soil.", "Find 5 - 10 g of soil."],
    ["Calculate 3 - 5 averages.", "Calculate 3 - 5 averages."],
    [
      "Evaluate 2 - 3 online sources for bias.",
      "Evaluate 2 - 3 online sources for bias.",
    ],
    [
      "Write 2 - 3 equations for the reaction.",
      "Write 2 - 3 equations for the reaction.",
    ],
    [
      "In lines 4 - 6, what does the expression mean?",
      "In lines 4 - 6, what does the expression mean?",
    ],
    ["A dose is equal to 2 - 3 drops.", "A dose is equal to 2 - 3 drops."],
    [
      "Compare 2 - 3 poems and 4 - 5 plays.",
      "Compare 2 - 3 poems and 4 - 5 plays.",
    ],
    ["Take it 2 - 3 times a day.", "Take it 2 - 3 times a day."],
    ["What is 2-3 weeks?", "What is 2-3 weeks?"],
    ["The pH is 6 - 8.", "The pH is 6 - 8."],
    ["The Court ruled 5 - 4.", "The Court ruled 5 - 4."],
    ["Find 3 - 5 examples.", "Find 3 - 5 examples."],
    ["The ratio is 3 - 1.", "The ratio is 3 - 1."],
  ];
  await verifyReadings(page, rows, ["Science", "English"]);
}

async function numberedHeadings(page) {
  const rows = [
    ["Homework 4 - x and y values", "Homework 4 - x and y values"],
    ["Case 1 - x > 0", "Case 1 - x greater than 0"],
    ["Method 1 - 5 × 6", "Method 1 - 5 times 6"],
    ["Item 3 - x + 2 = 5", "Item 3 - x plus 2 equals 5"],
    ["Year 6 – 3 cm squares", "Year 6 – 3 cm squares"],
    ["The pattern is n - 3.", "The pattern is n minus 3."],
    ["Method: 12 - 5 = 7", "Method: 12 minus 5 equals 7"],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
}

async function scienceExpressions(page) {
  const rows = [
    [
      "What is 45 - 18 grams rounded to the nearest ten?",
      "What is 45 minus 18 grams rounded to the nearest ten?",
    ],
    ["Work out 45 - 18 seconds first.", "Work out 45 minus 18 seconds first."],
    [
      "Calculate 45 - 18 minutes for each trial.",
      "Calculate 45 minus 18 minutes for each trial.",
    ],
    [
      "Calculate 30 - 12 degrees Celsius for each trial.",
      "Calculate 30 minus 12 degrees Celsius for each trial.",
    ],
    [
      "How much is 45 - 18 dollars altogether?",
      "How much is 45 minus 18 dollars altogether?",
    ],
    [
      "What is the value of 45 - 18 meters after rounding?",
      "What is the value of 45 minus 18 meters after rounding?",
    ],
    ["What is 45 - 18 yards?", "What is 45 minus 18 yards?"],
    ["What is 45 - 18 calories?", "What is 45 minus 18 calories?"],
    ["What is 45 - 18 days?", "What is 45 minus 18 days?"],
    [
      "Calculate 45 - 18 calories first.",
      "Calculate 45 minus 18 calories first.",
    ],
    ["Work out 45 - 18 students.", "Work out 45 minus 18 students."],
    ["What is half of 20 - 8 cookies?", "What is half of 20 minus 8 cookies?"],
    ["What is 10^5 - 10^3?", "What is 10 to the power of 5 minus 10 cubed?"],
    ["What is 10^5 - 1?", "What is 10 to the power of 5 minus 1?"],
    ["What is √9 - 2?", "What is square root of 9 minus 2?"],
    ["What is 6*2 - 3?", "What is 6*2 minus 3?"],
    ["What is 6 x 2 - 3?", "What is 6 x 2 minus 3?"],
    ["Work out {5 - 2}.", "Work out {5 minus 2}."],
    ["What is “45 - 18”?", "What is “45 minus 18”?"],
    ["What is 45 g - 18 g?", "What is 45 g minus 18 g?"],
    ["What is 30 °C - 12 °C?", "What is 30 degrees C minus 12 degrees C?"],
    [
      "What is 45 grams - 18 grams in words?",
      "What is 45 grams minus 18 grams in words?",
    ],
    ["Calculate 9 m/s - 4 m/s.", "Calculate 9 m/s minus 4 m/s."],
    ["What is 3/4 - 1/2?", "What is 3/4 minus 1/2?"],
    ["Work out 2 1/2 - 1 3/4.", "Work out 2 1/2 minus 1 3/4."],
    ["What is 5² - 3²?", "What is 5 squared minus 3 squared?"],
    ["What is (9 - 4) - 2?", "What is (9 minus 4) minus 2?"],
    ["What is 5 - -3?", "What is 5 minus negative 3?"],
    ["What is 45 – 18?", "What is 45 minus 18?"],
    ["Calculate 3 - 5 averages.", "Calculate 3 - 5 averages."],
    ["A dose is equal to 2 - 3 drops.", "A dose is equal to 2 - 3 drops."],
    ["What is 2-3 weeks?", "What is 2-3 weeks?"],
    [
      "Compare 2 - 3 poems and 4 - 5 plays.",
      "Compare 2 - 3 poems and 4 - 5 plays.",
    ],
    ["Add 1/2 - 3/4 cup of sugar.", "Add 1/2 - 3/4 cup of sugar."],
    ["Use 5 cm - 10 cm of wire.", "Use 5 cm - 10 cm of wire."],
    ["Boil for 5 min - 10 min.", "Boil for 5 min - 10 min."],
    ["The rod is 5 cm - 10 cm long.", "The rod is 5 cm - 10 cm long."],
    ["It costs $5 a day, 9 - 5.", "It costs $ 5 a day, 9 - 5."],
    ["Find 5 g - 10 g of soil.", "Find 5 g - 10 g of soil."],
  ];
  await verifyReadings(page, rows, ["Science", "English"]);
  // Exercise 4,160 single-unit and 3,840 paired-unit sums per browser
  // through the shipped Listen control, without mounting 8,000 full quizzes.
  const result = await page.evaluate(
    async ({ phrases, units, endings }) => {
      const { reader } = await import("/tour/speech.js");
      const { isMathSubject } = await import("/tour/latex.js");
      const speech = reader();
      const form = document.createElement("form");
      document.body.append(form);
      const misses = [];
      let count = 0;
      for (const phrase of phrases)
        for (const unit of units)
          for (const tail of endings) {
            const lefts =
              unit === "calories" || unit === "percent"
                ? ["45"]
                : ["45", "45 " + unit];
            for (const left of lefts) {
              const text = phrase + " " + left + " - 18 " + unit + tail;
              form.innerHTML = "<fieldset><legend></legend></fieldset>";
              form.querySelector("legend").textContent = text;
              speech.attach(form, isMathSubject("Science"));
              window.heard = [];
              form.querySelector(".listen").click();
              const words = window.heard.join("");
              if (words.split(" minus ").length !== 2 && misses.length < 4)
                misses.push({ text, words });
              count++;
            }
          }
      form.remove();
      return { count, misses };
    },
    {
      phrases: [
        "What is",
        "What's",
        "How much is",
        "Work out",
        "Calculate",
        "Compute",
        "Subtract",
        "Simplify",
        "What is the value of",
        "What is the answer to",
        "What is the result of",
        "What is the opposite of",
        "What is half of",
        "The answer to",
        "Which number is equal to",
        "Look at the expression",
      ],
      units: [
        "g",
        "kg",
        "cm",
        "mL",
        "m",
        "km",
        "s",
        "N",
        "J",
        "V",
        "\u00b0C",
        "grams",
        "seconds",
        "minutes",
        "hours",
        "degrees",
        "degrees Celsius",
        "dollars",
        "newtons",
        "joules",
        "yards",
        "calories",
        "days",
        "miles",
        "tons",
        "percent",
      ],
      endings: [
        "",
        ", please",
        " rounded to the nearest ten",
        " first",
        " in words",
        " for each trial",
        " and explain",
        " times 2",
        " if the scale balances",
        " of salt",
      ],
    },
  );
  assert.deepEqual(result, { count: 8000, misses: [] });
}

async function temperatureSubtraction(page) {
  const rows = [
    ["What is 30 °C - 12 °C?", "What is 30 degrees C minus 12 degrees C?"],
    ["What is 80 °F - 60 °F?", "What is 80 degrees F minus 60 degrees F?"],
    ["Find the net force: 10 N - 4 N.", "Find the net force: 10 N minus 4 N."],
    ["What is 50 J - 20 J?", "What is 50 J minus 20 J?"],
    [
      "Work out 45 grams - 18 grams first.",
      "Work out 45 grams minus 18 grams first.",
    ],
  ];
  await verifyReadings(page, rows, ["Mathematics"]);
}

async function calculationLists(page) {
  const rows = [
    [
      "Is 9 - 4 grams the same as 8 - 3 grams?",
      "Is 9 minus 4 grams the same as 8 minus 3 grams?",
    ],
    // An intervening instruction or sentence boundary resets the list.
    [
      "Work out 9 - 4, then read pages 2 - 6 and 10 - 12.",
      "Work out 9 minus 4, then read pages 2 - 6 and 10 - 12.",
    ],
    [
      "Compute 7-5.\n3 - 1 was the score.",
      "Compute 7 minus 5. 3 - 1 was the score.",
    ],
    [
      "What is 28-9, then 6 - 3, and also 17-8?",
      "What is 28 minus 9, then 6 minus 3, and also 17 minus 8?",
    ],
    [
      "Work out 7 - 5, 9 - 4 and 8 - 2.",
      "Work out 7 minus 5, 9 minus 4 and 8 minus 2.",
    ],
    [
      "Calculate 7 - 5; 9 - 4; 8 - 2.",
      "Calculate 7 minus 5; 9 minus 4; 8 minus 2.",
    ],
    [
      "What is 45 - 18, 9 - 4 and 8 - 2 in words?",
      "What is 45 minus 18, 9 minus 4 and 8 minus 2 in words?",
    ],
    ["What is 45-18 and 9-4?", "What is 45 minus 18 and 9 minus 4?"],
    [
      "Work out 7-5, 9-4 and 8-2.",
      "Work out 7 minus 5, 9 minus 4 and 8 minus 2.",
    ],
    [
      "What is 45 - 18 grams, 9 - 4 grams and 8 - 2 grams?",
      "What is 45 minus 18 grams, 9 minus 4 grams and 8 minus 2 grams?",
    ],
    [
      "Work out 45 - 18 and then 9 - 4.",
      "Work out 45 minus 18 and then 9 minus 4.",
    ],
    [
      "What is 45 - 18 apples and 9 - 4 apples?",
      "What is 45 minus 18 apples and 9 minus 4 apples?",
    ],
    ["Work out:\n45 - 18", "Work out: 45 minus 18"],
    [
      "Calculate:\n7 - 5\n9 - 4\n8 - 2",
      "Calculate: 7 minus 5 9 minus 4 8 minus 2",
    ],
    ["What is\n45 - 18 grams?", "What is 45 minus 18 grams?"],
    ["The answer to 45-18 was 27.", "The answer to 45 minus 18 was 27."],
    [
      "The value of 45-18 has two digits.",
      "The value of 45 minus 18 has two digits.",
    ],
    [
      "The expression 45-18 means take 18 from 45.",
      "The expression 45 minus 18 means take 18 from 45.",
    ],
    [
      "The number equal to 45 - 18 has two digits.",
      "The number equal to 45 minus 18 has two digits.",
    ],
    [
      "The number that is equal to 45 - 18 goes in the box.",
      "The number that is equal to 45 minus 18 goes in the box.",
    ],
    [
      "The value of 45 - 18 and 9 - 4 was written down.",
      "The value of 45 minus 18 and 9 minus 4 was written down.",
    ],
    [
      "To calculate 45 - 18 takes two steps.",
      "To calculate 45 minus 18 takes two steps.",
    ],
    ["Calculate 45 - 18 yourselves.", "Calculate 45 minus 18 yourselves."],
    [
      "Work out 9 - 4, then read pages 3-5.",
      "Work out 9 minus 4, then read pages 3-5.",
    ],
    [
      "Calculate 9 - 4 with 3 - 5 counters.",
      "Calculate 9 minus 4 with 3 - 5 counters.",
    ],
    ["What is 9 - 4 as 2 - 3 dots?", "What is 9 minus 4 as 2 - 3 dots?"],
    ["Read pages 4-6, 8-9 and 12-14.", "Read pages 4-6, 8-9 and 12-14."],
    [
      "The scores were 3 - 1, 2 - 0 and 4 - 2.",
      "The scores were 3 - 1, 2 - 0 and 4 - 2.",
    ],
    [
      "Mix 2 - 3 drops, 4 - 5 grams and 1 - 2 cups.",
      "Mix 2 - 3 drops, 4 - 5 grams and 1 - 2 cups.",
    ],
    [
      "Compute 3 - 5 averages, 2 - 3 totals and 1 - 2 ranges.",
      "Compute 3 - 5 averages, 2 - 3 totals and 1 - 2 ranges.",
    ],
    [
      "A dose is equal to 2 - 3 drops or 4 - 5 grains.",
      "A dose is equal to 2 - 3 drops or 4 - 5 grains.",
    ],
    ["What is 2-3 weeks or 4-5 weeks?", "What is 2-3 weeks or 4-5 weeks?"],
    ["Scores:\n3 - 1\n2 - 0", "Scores: 3 - 1 2 - 0"],
    ["Read these pages:\n4 - 6\n8 - 9", "Read these pages: 4 - 6 8 - 9"],
  ];
  await verifyReadings(page, rows, ["Science", "English"]);

  const samples = [];
  let lists = 0;
  for (const cue of listCues) {
    for (const dash of [" - ", "-"]) {
      const pairs = [
        "45-18",
        "9-4",
        "7.5-2.5",
        "1,250-300",
        "$9-$4",
        "20%-5%",
      ].map((pair) => pair.replace("-", dash));
      function list(body) {
        lists++;
        samples.push(cue + " " + body);
      }
      for (const x of pairs)
        for (const y of pairs) {
          for (const link of [" and ", " or ", ", ", "; ", ", and "])
            list(x + link + y + "?");
          list(x + ", " + y + " and 8 - 2?");
          list(x + "; " + y + "; 8 - 2.");
        }
      for (const unit of ["grams", "g", "°C", "dollars"]) {
        const [x, y, z] = [pairs[0], pairs[1], "8" + dash + "2"].map(
          (sum) => sum + " " + unit,
        );
        list(x + " and " + y + "?");
        list(x + ", " + y + " and " + z + "?");
      }
    }
  }
  const verbs =
    "has was does goes gives makes means shows takes helps needs requires involves uses leaves comes becomes belongs appears stays seems looks works tells represents describes completes balances matches fits lies stands says reads starts ends adds".split(
      " ",
    );
  const adverbs =
    "afterwards yourselves ourselves themselves regardless besides sometimes always perhaps its his yours ours theirs towards backwards forwards upwards downwards thus yes nevertheless nonetheless across less unless this as is plus minus times".split(
      " ",
    );
  let tails = 0;
  for (const cue of [
    ...basicCues,
    "The value of",
    "The answer to",
    "The result of",
    "The opposite of",
    "Half of",
    "Which number is equal to",
    "The number equal to",
    "The number that is equal to",
    "The expression",
    "To calculate",
    "Being able to compute",
  ]) {
    function follow(sum, words) {
      for (const word of verbs) {
        samples.push([cue, sum, word, "two."].join(" "));
        tails++;
      }
      for (const word of words) {
        samples.push([cue, sum, word, "if you can."].join(" "));
        tails++;
      }
    }
    for (const sum of [
      "45 - 18",
      "45-18",
      "45 – 18",
      "7.5 - 2.5",
      "10^5 - 10^3",
      "45 g - 18 g",
      "3/4 - 1/2",
      "1,250-300",
    ])
      follow(sum, adverbs);
    for (const link of [" and ", " or "]) {
      follow("45 - 18" + link + "9 - 4", adverbs.slice(0, 17));
      follow("7-5" + link + "9-4", adverbs.slice(0, 17));
    }
  }
  assert.equal(lists, 6760);
  assert.equal(tails, 16128);
  await verifyOperators(page, samples);
}

const basicCues = [
  "What is",
  "What's",
  "How much is",
  "Work out",
  "Calculate",
  "Compute",
  "Subtract",
  "Simplify",
  "What is the value of",
  "What is the answer to",
];
const listCues = [
  ...basicCues,
  "What is the result of",
  "What is the opposite of",
  "What is half of",
];

async function verifyOperators(page, samples) {
  // Compare spoken operators in generated lists and statements. Some tails
  // include the literal word "minus", so check the increase over the input.
  const misses = await page.evaluate(async (samples) => {
    const { reader } = await import("/tour/speech.js");
    const { isMathSubject } = await import("/tour/latex.js");
    const speech = reader();
    const form = document.createElement("form");
    document.body.append(form);
    const misses = [];
    for (const text of samples) {
      form.innerHTML = "<fieldset><legend></legend></fieldset>";
      form.querySelector("legend").textContent = text;
      speech.attach(form, isMathSubject("Science"));
      window.heard = [];
      form.querySelector(".listen").click();
      const words = window.heard.join("");
      const expected = text.split(/[-–]|\bminus\b/g).length;
      if (
        (/[-–]/.test(words) || words.split(/\bminus\b/).length !== expected) &&
        misses.length < 4
      )
        misses.push({ text, words });
    }

    form.remove();
    return misses;
  }, samples);
  assert.deepEqual(misses, []);
}

async function twoPartCalculations(page) {
  await verifyReadings(
    page,
    [
      ["What is 45 - 18 plus 9 - 4?", "What is 45 minus 18 plus 9 minus 4?"],
      [
        "What is 45 - 18 divided by 9 - 4?",
        "What is 45 minus 18 divided by 9 minus 4?",
      ],
      ["Subtract 9 - 4 from 45 - 18.", "Subtract 9 minus 4 from 45 minus 18."],
      ["Multiply 9 - 4 by 8 - 2.", "Multiply 9 minus 4 by 8 minus 2."],
      [
        "What is 45 - 18 as a fraction of 9 - 4?",
        "What is 45 minus 18 as a fraction of 9 minus 4?",
      ],
      [
        "Is the answer to 45-18 the same as 9-4?",
        "Is the answer to 45 minus 18 the same as 9 minus 4?",
      ],
      ["What is 3 times 9 - 4?", "What is 3 times 9 minus 4?"],
      ["What is 5 plus 9 - 4?", "What is 5 plus 9 minus 4?"],
      ["Work out 20 divided by 9 - 4.", "Work out 20 divided by 9 minus 4."],
      ["Work out 5, 9 - 4 and 8 - 2.", "Work out 5, 9 minus 4 and 8 minus 2."],
      ["What is 50% of 45 - 18?", "What is 50% of 45 minus 18?"],
      [
        "What is 45 - 18, 6 and 9 - 4?",
        "What is 45 minus 18, 6 and 9 minus 4?",
      ],
      [
        "What is 9 - 4 and 10 or 8 - 2?",
        "What is 9 minus 4 and 10 or 8 minus 2?",
      ],
      [
        "Is the value of 45 - 18 greater than 20 or 9 - 4?",
        "Is the value of 45 minus 18 greater than 20 or 9 minus 4?",
      ],
      [
        "Is the value of 9 - 4 equal to 5 and 8 - 2 equal to 6?",
        "Is the value of 9 minus 4 equal to 5 and 8 minus 2 equal to 6?",
      ],
      ["What is 9x4 - 3?", "What is 9x4 minus 3?"],
      ["What is 9 • 4 - 3?", "What is 9 • 4 minus 3?"],
      ["What is 12:30 - 11:15?", "What is 12:30 minus 11:15?"],
      ["What is |5 - 8|?", "What is |5 minus 8|?"],
      [
        "Work out 9 - 4, then read pages 2 - 6 and 10 - 12.",
        "Work out 9 minus 4, then read pages 2 - 6 and 10 - 12.",
      ],
      [
        "Work out 9 - 4 in 5-10 minutes.",
        "Work out 9 minus 4 in 5-10 minutes.",
      ],
      [
        "The answer to 9 - 4 is 5, not 3-5 apples.",
        "The answer to 9 minus 4 is 5, not 3-5 apples.",
      ],
      ["What is the score, 3-1 or 2-0?", "What is the score, 3-1 or 2-0?"],
      [
        "Calculate the speed over 5 - 10 seconds.",
        "Calculate the speed over 5 - 10 seconds.",
      ],
      [
        "Calculate 5 averages and 2 - 3 totals.",
        "Calculate 5 averages and 2 - 3 totals.",
      ],
      [
        "What is a dose of 5 or 6-8 drops?",
        "What is a dose of 5 or 6-8 drops?",
      ],
      [
        "What is 6 to 8 or 9-10 years old?",
        "What is 6 to 8 or 9-10 years old?",
      ],
    ],
    ["Science", "English"],
  );
  const samples = [];
  const operators = [
    "plus",
    "minus",
    "times",
    "divided by",
    "multiplied by",
    "over",
    "and",
    "or",
  ];
  const links = [
    ...operators,
    "from",
    "by",
    "to",
    "than",
    "not",
    "compared with",
    "together with",
    "instead of",
    "the same as",
    "greater than",
    "less than",
    "more than",
    "equal to",
    "equals",
    "as a fraction of",
    "as a percentage of",
  ];
  for (const cue of listCues)
    for (const ending of ["?", " in words.", " first."]) {
      for (const [x, y, n] of [
        ["45 - 18", "9 - 4", "6"],
        ["45-18", "9-4", "6"],
        ["7.5 - 2.5", "8 - 2", "20"],
        ["1,250 - 300", "$9 - $4", "3.5"],
        ["45 - 18 grams", "9 - 4 grams", "6 grams"],
        ["10^5 - 10^3", "9 - 4", "2"],
      ]) {
        for (const body of [
          ...links.map((link) => [x, link, y].join(" ")),
          ...operators.map((link) => [n, link, y].join(" ")),
          n + ", " + y,
          x + ", " + n + " and " + y,
          x + " and " + n + " or " + y,
          n + ", " + x + " and " + y,
          x + " plus " + n + " and " + y,
          x + " greater than " + n + " or " + y,
          x + ", then " + n + ", then " + y,
        ])
          samples.push(cue + " " + body + ending);
      }
    }
  assert.equal(samples.length, 9126);
  await verifyOperators(page, samples);
}

async function workingOptIn(page) {
  const items = [
    short,
    { ...short, config: { input: "text" }, subject: "English" },
    {
      ...short,
      config: { input: "algebra", mode: "equation", variables: ["x"] },
    },
    matching,
    choices({ a: "2", b: "4" }),
    choices({ a: "4", b: "6" }, true),
  ];
  for (const mode of ["practice", "assessment"]) {
    for (const item of items) {
      for (const flag of [undefined, false, true]) {
        const config = {
          ...item.config,
          ...(flag === undefined ? {} : { allowWorking: flag }),
        };
        await show(page, { ...item, config }, "student", null, { mode });
        assert.equal(
          await page.locator(".optionalWork").count(),
          Number(flag === true),
          item.itemType + " " + mode + " " + flag,
        );
        assert.equal(await page.locator(".optionalWork[open]").count(), 0);
      }
    }
    await show(page, writing, "student", null, { mode });
    assert.equal(await page.locator(".optionalWork").count(), 0);
    assert.equal(await page.locator("textarea[name=writing]").count(), 1);
  }
}
async function workingSelection(page) {
  await workingOptIn(page);
  for (const size of [laptop, phone]) {
    await page.setViewportSize(size);
    await page.evaluate(
      async (questions) => {
        const { composePage } = await import("/tour/compose.js");
        window.created = null;
        const ctx = {
          path: "#teacher/class",
          root: "/classes/example",
          delivery: true,
          personal: true,
          section: { title: "Math 5" },
          roster: [{ id: "learner", displayName: "Sample learner" }],
          members: [],
          go: () => {},
          call: async (path, method, body) => {
            if (path.startsWith("/items?"))
              return {
                data: questions.map((item, index) => ({
                  ...item,
                  id: "item" + index,
                  grade: "5",
                  standardCode: "Sample",
                })),
              };
            if (path.endsWith("/assignments") && method === "POST") {
              window.created = body;
              return { id: "assigned", learnerIds: ["learner"] };
            }
            throw Error("Unexpected route " + path);
          },
        };
        document.getElementById("main").replaceChildren(await composePage(ctx));
      },
      [short, matching, writing],
    );
    for (const pick of await page.locator(".questionlabel input").all())
      await pick.check();
    const next = page.getByRole("button", { name: "Continue", exact: true });
    await next.click();
    const options = page.locator("input[name=allowWorking]");
    assert.equal(await options.count(), 2);
    const summary = page
      .locator("summary")
      .filter({ hasText: "Show your work" });
    await summary.click();
    assert.equal(
      await page.locator("input[name=allowWorking]:checked").count(),
      0,
    );
    await options.nth(1).check();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.getByRole("button", { name: "Questions", exact: true }).click();
    await next.click();
    assert(await options.nth(1).isChecked());
    await page.getByRole("button", { name: "Assign", exact: true }).click();
    await page.waitForFunction(() => window.created);
    const created = await page.evaluate(() => window.created);
    assert.deepEqual(created.workingItemIds, ["item1"]);
    assert.deepEqual(created.itemIds, ["item0", "item1", "item2"]);
  }
}

const checks = {
  WorkingChoice: workingSelection,
  Working: optionalWorking,
  PR49: twoPartCalculations,
  PR48: calculationLists,
  PR47: temperatureSubtraction,
  PR46: scienceExpressions,
  PR45: numberedHeadings,
  PR44: arithmeticContexts,
  PR43: explainedArithmetic,
  PR42: equationHeadings,
  PR41: ordinarySubtraction,
  PR40: bracketedThousands,
  PR39: proseArithmetic,
  PR38: labelsAndLists,
  PR37: courseNames,
  PR36: otherReading,
  PR35: mathReading,
  PR34: longSumGaps,
  PR33: subjectFractions,
  PR32: subjectSpeech,
  PR31: bracketGaps,
  PR30: slashContext,
  PR29: everydaySpeech,
  PR28: questionSpacing,
  PR27: withheld,
  PR26: coordinateBrackets,
  PR24: spokenMath,
  PR19: choiceMath,
  PR21: brackets,
  PR22: actions,
  PR23: async (page, engine) => {
    await answerSpacing(page, engine);
    await page.setViewportSize(laptop);
    await lineSpacing(page, engine);
  },
};
for (const engine of [chromium, webkit]) {
  if (
    process.env.OQ_LAYOUT_ENGINE &&
    process.env.OQ_LAYOUT_ENGINE !== engine.name()
  )
    continue;
  const browser = await engine.launch({
    executablePath:
      (engine === chromium
        ? process.env.OPENQUIZME_HEADLESS_SHELL
        : process.env.OPENQUIZME_TEST_WEBKIT) || undefined,
    ...(engine === chromium
      ? { ignoreDefaultArgs: ["--hide-scrollbars"] }
      : {}),
  });
  try {
    for (const [name, check] of Object.entries(checks)) {
      if (process.argv.length > 2 && !process.argv.includes(name)) continue;
      const page = await open(browser, ["PR31", "PR34"].includes(name) ? 2 : 1);
      try {
        await check(page, engine.name());
        console.log(name, engine.name(), "passed");
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
