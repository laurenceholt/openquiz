// Exercise the actual school UI using only the disposable getting-in school.
import { checkBrackets, checkWrittenSubmit } from "./student-layout.mts";
import { offline } from "./offline.mts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { webkit, type Page, type Browser } from "playwright";

export async function english(
  page: Page,
  browser: Browser,
  origin: string,
  group: string,
  teacher: Record<string, string>,
  agent: Record<string, string>,
) {
  const root = "/classes/" + group;
  const url = (path: string) => origin + "/api/v1" + path;
  const students = await page.request.get(url(root + "/learners"), {
    headers: teacher,
  });
  const learner = (await students.json()).data[0].id;
  async function post(path: string, data: object, headers = agent) {
    const r = await page.request.post(url(path), {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data,
    });
    assert(r.ok(), path + " " + r.status());
    return r.json();
  }
  async function question(
    stem: string,
    config: object,
    rubric: unknown,
    extra: object = {},
  ) {
    return (
      await post("/questions", {
        subject: "English",
        grade: "5",
        itemType: "ShortAnswer",
        stem,
        config,
        rubric,
        ...extra,
      })
    ).itemId;
  }
  const assign = (title: string, itemIds: string[], extra: object = {}) =>
    post(root + "/assignments", {
      title,
      itemIds,
      learnerIds: [learner],
      ...extra,
    });
  let card = await post(
    root + "/learners/" + learner + "/card",
    { mode: "pin" },
    teacher,
  );
  async function open(
    task: string,
    width = 390,
    done = false,
    engine = browser,
  ) {
    const device = await engine.newContext({
      ignoreHTTPSErrors: true,
      viewport: {
        width,
        height: width === 390 ? 844 : width === 820 ? 1180 : 768,
      },
      isMobile: width <= 820,
      hasTouch: width <= 820,
    });
    const student = await device.newPage();
    student.setDefaultTimeout(8000);
    student.on("response", (r) => {
      if (r.status() >= 400)
        console.error(
          engine.browserType().name(),
          r.status(),
          new URL(r.url()).pathname,
        );
    });
    await device.route("**/*", (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    await student.goto(
      origin + "/#join=" + card.joinCode + "&assignment=" + task,
    );
    await student.locator("input[name=pin]").fill(card.pin);
    const payload = student.waitForResponse((r) =>
      r.url().endsWith("/practice/" + task),
    );
    await student.getByRole("button", { name: "Open quiz" }).click();
    const data = await (await payload).text();
    assert(!data.includes('"rubric"') && !data.includes("City of Paris"));
    await student.locator(done ? ".gradeBanner" : ".player").waitFor();
    assert(
      await student.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    );
    return student;
  }
  const math = { subject: "Mathematics" };
  const layoutItems = [
    await question(
      "Solve (3/4)x = 24. Type only the value of x.",
      { forms: ["integer"], unit: "" },
      "32",
      math,
    ),
    await question(
      "Which expression is three quarters of x?",
      { options: { a: "(3/4)x", b: "4x" }, min: 1, max: 1 },
      ["a"],
      { ...math, itemType: "MultipleChoice" },
    ),
    await question(
      "Solve \\(4(x-3)=20\\). Show your steps and finish with the value of x.",
      { maxPoints: 2 },
      "Explain the operations.",
      { ...math, itemType: "WrittenResponse" },
    ),
  ];
  const assignmentUrl = page.url().split("/assignment/")[0] + "/assignment/";
  async function schoolMath(engine: Browser) {
    const task = await assign(
      "Math layout " + engine.browserType().name(),
      layoutItems,
      { mode: "assessment" },
    );
    const student = await open(task.id, 1024, false, engine);
    try {
      const skip = student.getByRole("button", { name: "Skip", exact: true });
      await checkBrackets(student.locator(".player"), "Student stem");
      await skip.click();
      await checkBrackets(
        student.locator(".player .richLabel"),
        "Student choice",
      );
      await skip.click();
      await checkWrittenSubmit(student);
    } finally {
      await student.context().close();
    }
    await page.goto(assignmentUrl + task.id);
    await checkBrackets(
      page.locator(".outlineBody > p").first(),
      "Teacher question list",
    );
    const preview = page.locator(".assignedPreview").nth(1);
    await preview.locator("summary").click();
    await checkBrackets(
      preview.locator(".richLabel"),
      "Teacher choice preview",
    );
    console.log(
      "Plain-text fractions and written Submit passed",
      engine.browserType().name(),
    );
  }
  await schoolMath(browser);

  // Optional steps must survive the real school UI, API and grid round trip.
  const withSteps = await question(
    "What is three fourths of 32?",
    { forms: ["integer"], unit: "", allowWorking: true },
    "24",
    { subject: "Mathematics" },
  );
  const stepsTask = await assign("Optional steps", [withSteps]);
  const stepsPage = await open(stepsTask.id);
  try {
    await stepsPage.locator(".optionalWork summary").click();
    await stepsPage
      .locator(".optionalWork textarea")
      .fill("3/4 of 32\n3 × 8 = 24");
    await stepsPage.getByRole("button", { name: "Type instead" }).click();
    await stepsPage.locator("input[name=number]").fill("24");
    await stepsPage.getByText("Draft saved", { exact: true }).waitFor();
    await stepsPage.reload();
    await stepsPage.locator(".optionalWork textarea").waitFor();
    assert.equal(await stepsPage.locator(".stepsPreview mfrac").count(), 1);
    await stepsPage.locator(".player button[type=submit]").click();
    await stepsPage.getByText(/1 of 1 correct/).waitFor();
    await stepsPage.locator(".workReview mfrac").waitFor();
  } finally {
    await stepsPage.context().close();
  }
  await page.goto(assignmentUrl + stepsTask.id);
  await page.locator("button.mark.right").click();
  const stepReview = page.locator("dialog[open] .workReview");
  await stepReview.locator("mfrac").waitFor();
  assert.match(await stepReview.innerText(), /3 × 8 = 24/);
  await page.keyboard.press("Escape");
  console.log(
    "Optional steps, resumed draft, automatic score and teacher grid passed.",
  );

  const q = await question("Name the capital of France.", { input: "text" }, [
    "Paris",
    "City of Paris",
  ]);
  const first = await question("First city?", { input: "text" }, ["Paris"]);
  const last = await question("Last city?", { input: "text" }, ["Lyon"]);
  const three = await assign("Navigate", [first, q, last], {
    mode: "assessment",
  });
  const child = await open(three.id);
  const input = child.getByLabel("Your answer");
  const press = (name: string) =>
    child.getByRole("button", { name, exact: true }).click();
  await input.fill("Paris");
  await press("Skip");
  await child
    .getByText("Name the capital of France.", { exact: true })
    .waitFor();
  await child.getByText("3 unanswered", { exact: true }).click();
  await press("Question 3");
  await input.fill("Lyon");
  await press("Submit answer");
  await child.getByText("2 unanswered", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "Paris");
  await press("Submit answer");
  await child.getByText("1 unanswered", { exact: true }).waitFor();
  assert.equal(await child.getByRole("button", { name: "Skip" }).count(), 0);
  await input.fill("Paris");
  await press("Submit answer");
  await child.getByText(/3 of 3 correct/).waitFor();
  await child.context().close();
  console.log("Skip, jump, unsent draft and out-of-order assessment passed.");
  // Send a real browser hand-in to the school service and check both views.
  const number = await question(
    "Solve \\(3x-8=-14\\).",
    { forms: ["integer"], unit: "" },
    "-2",
    { subject: "Mathematics" },
  );
  const steps = await question(
    "How did you solve the equation? Show your steps.",
    { maxPoints: 4 },
    "Explain the operations.",
    { subject: "Mathematics", itemType: "WrittenResponse" },
  );
  const partial = await assign("Check my work", [number, steps], {
    mode: "assessment",
  });
  const laptop = await open(partial.id, 1024);
  const action = (name: string) =>
    laptop.getByRole("button", { name, exact: true }).click();
  await laptop.locator("math-field").waitFor();
  await action("Finish · 2 blank");
  await laptop.getByText(/2 questions are blank/).waitFor();
  await action("Cancel");
  await action("Minus");
  await action("2");
  const submitBox = await laptop.locator(".player [type=submit]").boundingBox();
  assert(submitBox && submitBox.y + submitBox.height <= 768);
  await action("Submit answer");
  await laptop.getByRole("group", { name: "Math symbols" }).waitFor();
  await laptop.locator("textarea[name=writing]").fill("An unfinished draft");
  await laptop.getByText("Draft saved", { exact: true }).waitFor();
  await action("Finish · 1 blank");
  await action("Hand in");
  await laptop.locator(".gradeBanner").waitFor();
  assert.equal(await laptop.locator(".scoreCircle").count(), 0);
  await laptop.getByRole("link", { name: "My assignments" }).first().click();
  const completed = laptop
    .locator(".practiceCard")
    .filter({ hasText: "Check my work" });
  await completed.getByText("Submitted").waitFor();
  const endpoint = root + "/assignments/" + partial.id;
  const partialGrid = await page.request.get(url(endpoint + "/grid"), {
    headers: teacher,
  });
  assert.equal((await partialGrid.json()).averagePercent, 20);
  const released = await page.request.post(url(endpoint + "/release-scores"), {
    headers: teacher,
  });
  assert(released.ok());
  await completed.click();
  await laptop.getByText("1 of 5 points").waitFor();
  await laptop.getByText("Blank", { exact: true }).waitFor();
  assert.equal(await laptop.getByText("An unfinished draft").count(), 0);
  await laptop.context().close();
  await page.goto(assignmentUrl + partial.id);
  const finished = page.getByText("1 / 1 finished", { exact: true });
  const teacherAction = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await finished.waitFor();
  await teacherAction("Cancel assignment");
  await teacherAction("Yes, cancel");
  await page
    .getByText("This assignment is cancelled.", { exact: true })
    .waitFor();
  await finished.waitFor();
  await page
    .locator(".studentAnswer")
    .getByText("1 / 5 points", { exact: true })
    .waitFor();
  await teacherAction("Reopen assignment");
  await teacherAction("Reopen");
  await page.getByText("Class average 20%", { exact: true }).waitFor();
  console.log(
    "Hand-in with a blank, release, review, cancellation and reopening passed.",
  );

  await offline(await open((await assign("Reconnect", [q])).id));
  const words = await assign("Cities", [q], {
    closesAt: "2034-05-16T12:30:00Z",
  });
  const phone = await open(words.id);
  assert.equal(await phone.locator("math-field").count(), 0);
  await phone.getByLabel("Your answer").fill("pARis");
  await phone.locator(".player button[type=submit]").click();
  await phone.getByText(/1 of 1 correct/).waitFor();
  await phone.getByText("Correct answer", { exact: true }).waitFor();
  await phone.getByText("Paris", { exact: true }).waitFor();
  const grid = await page.request.get(
    url(root + "/assignments/" + words.id + "/grid"),
    { headers: teacher },
  );
  assert.equal((await grid.json()).rows[0].answers[q].answer, "pARis");
  await phone.context().close();
  console.log("Typed words and private answer keys passed.");
  const choices = {
    options: { a: "At the lake", b: "At school" },
    min: 1,
    max: 1,
  };
  const reading = await assign(
    "Reading and writing",
    [
      await question("Where did the trip start?", choices, ["a"], {
        itemType: "MultipleChoice",
      }),
      await question("Where did the trip end?", choices, ["b"], {
        itemType: "MultipleChoice",
      }),
      await question(
        "Explain the decision in a paragraph.",
        { maxPoints: 4 },
        "Use two details from the story.",
        { itemType: "WrittenResponse" },
      ),
    ],
    { mode: "assessment" },
  );
  const reader = await open(reading.id);
  for (const option of ["a", "b"]) {
    await reader.locator('input[value="' + option + '"]').check();
    await reader.getByRole("button", { name: "Submit answer" }).click();
  }
  const response = reader.getByLabel(/Your response/);
  assert.equal(
    await reader.getByRole("group", { name: "Math symbols" }).count(),
    0,
  );
  await response.fill(
    "They turned back because the bridge was closed. The sign mentioned flooding.",
  );
  await reader.getByText("Draft saved", { exact: true }).waitFor();
  const saved = await response.inputValue();
  const originalUrl = reader.url();
  const cookie = (await reader.context().cookies()).find(
    (c) => c.name === "__Host-oq-session",
  );
  assert(cookie?.httpOnly && cookie.secure && cookie.sameSite === "Strict");
  assert(!originalUrl.includes(cookie.value));
  assert(
    await reader.evaluate(
      () =>
        !document.cookie.includes("oq-session") &&
        localStorage.length === 1 &&
        localStorage.getItem("oq-sign-in-mode") === "join" &&
        !sessionStorage.length,
    ),
  );
  await reader.goto(origin + "/");
  await reader.getByRole("link", { name: /Reading and writing/ }).click();
  await response.waitFor();
  await reader.reload();
  await response.waitFor();
  assert.equal(reader.url(), originalUrl);
  assert.equal(await response.inputValue(), saved);
  // A normal refresh can also happen before the debounce timer fires.
  const revised = saved + " We went home.";
  await response.fill(revised);
  await reader.reload();
  await response.waitFor();
  assert.equal(await response.inputValue(), revised);
  const sibling = await reader.context().newPage();
  sibling.setDefaultTimeout(6000);
  await sibling.goto(origin + "/");
  await sibling.getByRole("link", { name: /Reading and writing/ }).click();
  await sibling.getByLabel(/Your response/).waitFor();
  await reader.getByRole("button", { name: "Submit answer" }).click();
  await reader.getByText("Waiting for your teacher", { exact: true }).waitFor();
  await reader.getByRole("button", { name: "Sign out" }).click();
  for (const tab of [reader, sibling]) {
    await tab.locator("input[name=pin]").waitFor();
    assert.equal(await tab.locator("input[name=pin]").inputValue(), "");
    assert.equal(await tab.locator("input[name=joinCode]").inputValue(), "");
    await tab.goBack();
    await tab.locator("input[name=pin]").waitFor();
    assert.equal(await tab.locator(".player,.gradeBanner,textarea").count(), 0);
    assert(!(await tab.locator("body").innerText()).includes(saved));
    await tab.goto(originalUrl);
    await tab.locator("input[name=pin]").waitFor();
    await tab.close();
  }
  await reader.context().close();
  console.log(
    "Third question, draft, shared tabs and sign-out history passed.",
  );
  await page.goto(
    page.url().split("/assignment/")[0] + "/assignment/" + reading.id,
  );
  await page.getByText("Class average pending").waitFor();
  const keys = page.getByText("Questions and answer key", { exact: true });
  await keys.click();
  assert.equal(
    await page
      .locator(".responseGrid details")
      .getByText("Correct answer", { exact: true })
      .count(),
    2,
  );
  await keys.click();
  await page.getByRole("button", { name: /Needs marking/ }).click();
  await page
    .locator("#dialog")
    .getByText("Use two details from the story.")
    .waitFor();
  await page
    .getByLabel("Answer comment shown with results")
    .fill("Use <one> more detail.");
  await page.getByLabel("Points out of 4").fill("3");
  await page.getByRole("button", { name: "Save review" }).click();
  await page.getByText("Class average 83%").waitFor();
  async function commentButton(name: string) {
    const button = page.getByRole("button", { name, exact: true });
    const belowName = await button.evaluate((el) => {
      const student = el.closest("th")!.querySelector("a")!;
      return (
        el.getBoundingClientRect().top >= student.getBoundingClientRect().bottom
      );
    });
    assert.ok(belowName, name + " should be below the student name");
    return button;
  }
  await (await commentButton("Quiz comment")).click();
  await page
    .getByLabel("Quiz comment shown with results")
    .fill("A clear argument.");
  await page.getByRole("button", { name: "Save comment" }).click();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  await commentButton("Edit quiz comment");
  await page.getByRole("button", { name: "Release scores" }).click();
  await page.getByRole("button", { name: "Release", exact: true }).click();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  const report = await open(reading.id, 390, true);
  await report.getByText("5 of 6 points").waitFor();
  await report.getByText("Use <one> more detail.").waitFor();
  await report.getByText("A clear argument.").waitFor();
  await report.context().close();
  console.log("Mixed quiz, draft, teacher rubric, points and release passed.");

  const text = Array(120)
    .fill(
      "Mountain streams sometimes overflow and families shelter together overnight nearby.",
    )
    .join("\n\n");
  assert.equal(text.split(/\s+/).length, 1200);
  const { id: passageId } = await post("/passages", {
    title: "Mountain streams",
    text,
  });
  const questions = [];
  for (let i = 1; i <= 5; i++)
    questions.push(
      await question(
        "Reading question " + i + " · Where did they meet?",
        choices,
        ["a"],
        { itemType: "MultipleChoice", passageId },
      ),
    );
  async function readSet(width: number, engine = browser) {
    const quiz = await assign("Reading set", questions, {
      mode: "assessment",
      shuffleItems: true,
    });
    const student = await open(quiz.id, width, false, engine);
    try {
      const article = student.getByRole("article", {
        name: "Mountain streams",
      });
      await article.waitFor();
      assert.equal(await article.locator("p").textContent(), text);
      const scroll = await article.evaluate((el) => {
        el.scrollTop = 320;
        return el.scrollTop;
      });
      assert.equal(scroll, 320);
      for (let i = 1; i <= 5; i++) {
        await student
          .locator(".player")
          .getByText("Reading question " + i + " ·", { exact: false })
          .waitFor();
        const box = (await article.boundingBox())!;
        const form = (await student.locator(".player").boundingBox())!;
        assert(
          width === 390
            ? box.y + box.height <= form.y
            : box.x + box.width <= form.x,
        );
        assert(
          box.y >= 0 &&
            box.y <= (width === 390 ? 240 : 370) &&
            form.y < (width === 390 ? 735 : 645),
        );
        assert.equal(await article.evaluate((el) => el.scrollTop), scroll);
        await student.locator('input[value="a"]').check();
        await student.getByRole("button", { name: "Submit answer" }).click();
      }
      await student.getByText(/5 of 5 correct/).waitFor();
      console.log(
        "Passage, scroll position and five responses passed",
        engine.browserType().name(),
        width,
      );
    } finally {
      await student.context().close();
    }
  }
  const audioId = await question(
    "Compare \\(\\frac{1}{3}\\) and \\(x^2\\).",
    { options: { a: "1/2", b: "3/4" }, min: 1, max: 1 },
    ["a"],
    {
      ...math,
      itemType: "MultipleChoice",
      widgets: [
        { kind: "table", headers: ["Time", "Miles"], rows: [["2", "5"]] },
        {
          kind: "numberLine",
          minimum: 0,
          maximum: 2,
          step: 1,
          hideLabels: [1],
          points: [{ value: 1, label: "P" }],
        },
      ],
    },
  );
  const spoken = await assign("Read aloud", [audioId]);
  async function listen(width: number, engine = browser) {
    const child = await open(spoken.id, width, false, engine);
    try {
      await child.evaluate(() => {
        (window as any).__name = (value: unknown) => value;
      });
      await child.evaluate(() => {
        const device = { lang: "en-US", localService: true };
        const win = window as any;
        win.calls = [];
        Object.defineProperty(window, "speechSynthesis", {
          configurable: true,
          value: {
            getVoices: () => [{ lang: "en-US", localService: false }, device],
            cancel: () => win.calls.push("cancel"),
            speak: (u: any) => {
              win.calls.push(u.voice === device ? u.text : "wrong voice");
              u.onend?.();
            },
          },
        });
        Object.defineProperty(window, "SpeechSynthesisUtterance", {
          configurable: true,
          value: class {
            constructor(public text: string) {}
          },
        });
      });
      const button = child.getByRole("button", {
        name: "Listen to question",
        exact: true,
      });
      await button.focus();
      await child.keyboard.press("Enter");
      await child
        .getByRole("button", { name: "Listen to choice A" })
        .press("Space");
      await child.getByRole("button", { name: "Listen to choice B" }).click();
      const speech = await child.evaluate(() =>
        (window as any).calls.join(" "),
      );
      assert.match(speech, /one third/i);
      assert.match(speech, /x squared/i);
      assert.match(speech, /Time.? 2.*Miles.? 5/i);
      assert.match(speech, /number line.*unlabeled with filled point P/i);
      assert.match(speech, /one half.*three (quarters|fourths)/i);
      assert(!speech.includes("wrong voice"));
      assert.equal(await child.locator("input:checked").count(), 0);
      await child.evaluate(() => {
        (window as any).speechSynthesis.getVoices = () => [
          { lang: "en-US", localService: false },
        ];
      });
      await button.click();
      await child.getByText(/on this device/i).waitFor();
      assert(
        !(await child.evaluate(() =>
          (window as any).calls.includes("wrong voice"),
        )),
      );
      console.log(
        "Listen controls, local voice, math and keyboard passed",
        engine.browserType().name(),
        width,
      );
    } finally {
      await child.context().close();
    }
  }
  await listen(1366);
  await listen(390);
  await readSet(1366);
  await readSet(390);
  // A fast test run signs in more than twelve times per minute. Give
  // the second device group its own card without relaxing school limits.
  card = await post(
    root + "/learners/" + learner + "/card",
    { mode: "pin" },
    teacher,
  );
  if (process.env.OPENQUIZME_TEST_WEBKIT) {
    const mobile = await webkit.launch({
      executablePath: process.env.OPENQUIZME_TEST_WEBKIT,
    });
    try {
      await schoolMath(mobile);
      await listen(820, mobile);
      await listen(390, mobile);
      await readSet(390, mobile);
      const wk = await assign("Tablet refresh", [q]);
      const tab = await open(wk.id, 390, false, mobile);
      const input = tab.getByLabel("Your answer");
      // A dropped request can leave the browser online the whole time.
      await tab.route("**/drafts/*", (route) => route.abort(), { times: 1 });
      await input.fill("Paris");
      await tab.getByText("Not saved yet. We'll keep trying.").waitFor();
      await tab.getByText("Draft saved", { exact: true }).waitFor();
      await tab.goto(origin + "/");
      await tab.getByRole("link", { name: /Tablet refresh/ }).click();
      await input.waitFor();
      await tab.reload();
      await input.waitFor();
      assert.equal(await input.inputValue(), "Paris");
      await tab.getByRole("button", { name: "Sign out" }).click();
      await tab.locator("input[name=pin]").waitFor();
      await tab.goBack();
      await tab.locator("input[name=pin]").waitFor();
      assert.equal(await tab.locator(".player").count(), 0);
      await tab.context().close();
      console.log(
        "Mobile WebKit interrupted draft, reload and sign-out passed.",
      );
    } finally {
      await mobile.close();
    }
  }
  const legacy = await question(
    "They met at the lake by the bridge. Where did they meet?",
    choices,
    ["a"],
    { itemType: "MultipleChoice" },
  );
  const original = await assign("Short reading", [legacy], {
    readAloud: false,
    mode: "assessment",
  });
  const small = await open(original.id);
  await small
    .locator(".player")
    .getByText(/at the lake by the bridge/)
    .waitFor();
  assert.equal(await small.locator("article").count(), 0);
  assert.equal(await small.getByRole("button", { name: /Listen/ }).count(), 0);
  await small.context().close();
  console.log("Embedded one-question reading passed.");

  // Use an existing completed quiz so both runs can be checked in the UI.
  await page.goto(
    page.url().split("/assignment/")[0] + "/assignment/" + words.id,
  );
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  async function manage() {
    await click("Manage students");
    await page
      .getByRole("combobox", { name: "Student on this assignment" })
      .selectOption(learner);
  }
  await manage();
  await click("Remove from assignment");
  await click("Remove student");
  await page.getByText("No current students").waitFor();
  await manage();
  await click("Add to assignment");
  await page.locator(".matrix .mark.right").waitFor();
  await manage();
  await page.getByLabel("Individual due date").fill("2035-05-16T12:30");
  await click("Keep open until due date");
  await click("Save dates");
  await page.locator("#dialog").waitFor({ state: "hidden" });
  await manage();
  assert.equal(
    await page.getByLabel("Individual due date").inputValue(),
    "2035-05-16T12:30",
  );
  assert.equal(
    await page.getByLabel("Individual closing time").inputValue(),
    "2035-05-16T12:30",
  );
  await click("Restart quiz");
  await click("Confirm restart");
  await page.locator(".matrix [aria-label='No answer']").waitFor();
  const again = await open(words.id);
  await again.getByLabel("Your answer").fill("London");
  await again.getByText("Draft saved", { exact: true }).waitFor();
  await again.locator(".player button[type=submit]").click();
  await again.getByText(/0 of 1 correct/).waitFor();
  await again.context().close();
  await manage();
  await page.getByText("Attempt 1", { exact: true }).click();
  await page.locator("#dialog").getByText(/pARis/).waitFor();
  await click("Done");
  console.log(
    "Teacher removal, restoration, extension, restart, mobile resubmission and history passed.",
  );
}
