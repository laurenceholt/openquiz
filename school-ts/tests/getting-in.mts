// Run via python -m tests.getting_in, with a new local PostgreSQL cluster.
import { createServer } from "node:net";
import { createServer as https } from "node:https";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { DB, database } from "../src/core.ts";
import { migrate } from "../src/install.ts";
import { invite } from "../src/onboarding.ts";
import { english } from "./english.mts";
import { listen } from "../src/local.ts";
const pool = database(process.env.OPENQUIZME_TEST_DATABASE_URL!);
const messages: string[] = [];
const smtp = createServer((socket) => {
  let data = false,
    body = "";
  const reply = (s: string) => socket.write(s + "\r\n");
  reply("220 local");
  createInterface({ input: socket }).on("line", (line) => {
    if (data && line !== ".") {
      body += line + "\n";
      return;
    }
    if (data) {
      messages.push(body);
      data = false;
      body = "";
    }
    if (line === "DATA") {
      data = true;
      reply("354 start");
    } else if (line === "QUIT") socket.end("221 done\r\n");
    else reply("250 OK");
  });
});
smtp.listen(0, "127.0.0.1");
await once(smtp, "listening");
// Exercise actual Secure cookies in both engines. Nothing leaves loopback.
function testCertificate() {
  const dir = mkdtempSync(join(tmpdir(), "oq-local-tls-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-keyout",
        "key.pem",
        "-out",
        "cert.pem",
      ],
      { cwd: dir, stdio: "ignore" },
    );
    return {
      key: readFileSync(join(dir, "key.pem")),
      cert: readFileSync(join(dir, "cert.pem")),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const handler = listen(pool, 0);
await once(handler, "listening");
handler.close();
const app = https(testCertificate(), (req, res) =>
  handler.emit("request", req, res),
);
app.listen(0, "127.0.0.1");
await once(app, "listening");
const origin = "https://127.0.0.1:" + app.address()!.port;
Object.assign(process.env, {
  OQ_MAIL_FROM: "sender@example.invalid",
  OQ_INVITE_EMAIL: "teacher@example.invalid",
  OQ_SMTP_HOST: "127.0.0.1",
  OQ_SMTP_PORT: String(smtp.address()!.port),
  OQ_PUBLIC_ORIGIN: origin,
});
const browser = await chromium.launch({
  executablePath: process.env.OPENQUIZME_HEADLESS_SHELL,
});
try {
  const client = await pool.connect();
  try {
    const db = new DB(client);
    await migrate(db);
    await invite(db);
  } finally {
    client.release();
  }
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(6000);
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  page.on("response", (r) => {
    if (r.status() >= 400) console.error(r.status(), new URL(r.url()).pathname);
  });
  const mail = async (kind: string) => {
    const msg = messages.shift()!;
    assert(msg);
    const link = msg
      .replace(/=\n/g, "")
      .replace(/=3D/g, "=")
      .split("\n")
      .find((s) => s.startsWith(origin + "/#" + kind + "="));
    assert(link, "Missing one-time email link");
    await page.goto(link);
  };
  const fill = async (data: Record<string, string>) => {
    for (const [k, v] of Object.entries(data))
      await page.locator('[name="' + k + '"]').fill(v);
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const pass = "Fictional password for this test";
  const login = { schoolCode: "elm", username: "casey" };
  await mail("invite");
  await fill({
    ...login,
    name: "Casey",
    school: "Elm",
    title: "Math 6",
    subject: "Math",
    password: pass,
  });
  const signed = page.waitForResponse((r) => r.url().endsWith("/auth/signup"));
  await button("Create school and class").click();
  const user = await (await signed).json();
  await button("Add students").click();
  await page
    .locator("textarea")
    .fill(
      Array.from({ length: 25 }, (_, i) => "Student " + (i + 1)).join("\n"),
    );
  await page
    .locator("dialog")
    .getByRole("button", { name: "Add students" })
    .click();
  await page.getByText("25 students", { exact: true }).first().waitFor();
  assert(!("token" in user));
  assert.equal(
    (
      await pool.query(
        "SELECT expires_at-issued_at=interval '8 hours' AS ok FROM credential WHERE id=$1",
        [user.credentialId],
      )
    ).rows[0].ok,
    true,
  );
  const teacher = {
    "X-Open-Quiz-Browser": user.credentialId,
    Origin: origin,
    "X-Open-Quiz-Role": "teacher",
  };
  const grant = await page.request.post(origin + "/api/v1/me/agents", {
    headers: teacher,
    data: { agentName: "Test coach" },
  });
  assert.equal(grant.status(), 201);
  const agent = {
    Authorization: "Bearer " + (await grant.json()).token,
    "Idempotency-Key": "sample",
  };
  const item = await page.request.post(origin + "/api/v1/questions", {
    headers: agent,
    data: {
      subject: "Math",
      grade: "6",
      stem: "What is half of four?",
      itemType: "MultipleChoice",
      config: { options: { a: "2", b: "3" }, min: 1, max: 1 },
      rubric: ["a"],
    },
  });
  assert.equal(item.status(), 201);
  const group = (
    await (
      await page.request.get(origin + "/api/v1/classes", { headers: teacher })
    ).json()
  ).data[0].id;
  const queued = await page.request.post(
    origin + "/api/v1/classes/" + group + "/cards/request",
    { headers: agent, data: {} },
  );
  assert.deepEqual(await queued.json(), {
    count: 25,
    link: "/#cards=" + group,
  });
  await button("Teach").click();
  await page.getByLabel("Card type").selectOption("icons");
  await button("Open requested cards").click();
  await page.locator(".studentSlip").first().waitFor({ timeout: 20000 });
  assert.equal(await page.locator(".studentSlip").count(), 25);
  const pdf = await page.pdf({ format: "Letter" });
  assert(pdf.length > 10000);
  await button("Hide cards").click();
  await button("Print cards for this class").waitFor();
  await page.locator("a.rosterRow").first().waitFor();
  assert.equal(await page.locator("a.rosterRow").count(), 25);
  await page.locator("a.rosterRow").first().click();
  const checkDialog = async (width: number) => {
    await page.setViewportSize({ width, height: 844 });
    const fits = await page
      .locator("dialog[open]")
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.getBoundingClientRect().right <= window.innerWidth &&
          document.documentElement.scrollWidth <= window.innerWidth + 1,
      );
    assert(fits, "Dialog overflow at " + width);
  };
  await button("Accommodations").click();
  await page.getByText("Save accommodations", { exact: true }).waitFor();
  await checkDialog(390);
  await checkDialog(768);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("spinbutton", { name: "Extra time" }).fill("50");
  await page.getByLabel("Allow pasting", { exact: false }).check();
  await button("Save accommodations").click();
  await page.getByText("Accommodations saved for new assignments.").waitFor();
  await button("New PIN").click();
  await button("Issue card").click();
  await button("Print card").waitFor();
  assert((await page.pdf()).length > 1000);
  await page.goBack();
  await page.locator("a.rosterRow").first().waitFor();
  await page.getByRole("link", { name: "New assignment" }).first().click();
  await page.locator(".bankitem input").first().check();
  await button("Continue").click();
  await page.getByText("Timing and answer settings").click();
  await page.getByLabel("Time limit in minutes").fill("20");
  const grid = page.waitForResponse(
    (r) => r.url().endsWith("/events") && r.request().method() === "GET",
  );
  const assign = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/assignments"),
  );
  await button("Assign").click();
  const assigned = await assign;
  assert.equal(assigned.status(), 201);
  assert.equal((await assigned.json()).learnerIds.length, 25);
  assert.equal((await grid).status(), 200);
  const dashboard = page.url();
  await page.reload();
  await page.locator(".matrix").waitFor();
  assert.equal(page.url(), dashboard);
  console.log("Teacher refresh kept role and assignment.");
  await page
    .locator(".matrix")
    .getByRole("link", { name: "Student 1", exact: true })
    .click();
  await button("Adjust for this quiz").click();
  const minutes = page.getByRole("spinbutton", { name: "Extra minutes" });
  assert.equal(await minutes.inputValue(), "10");
  await checkDialog(390);
  await page.setViewportSize({ width: 1280, height: 800 });
  assert(await page.getByLabel("Allow pasting", { exact: false }).isChecked());
  await minutes.fill("12");
  await button("Save for this quiz").click();
  await page.getByText("Quiz settings saved.").waitFor();
  await button("Adjust for this quiz").click();
  assert.equal(await minutes.inputValue(), "12");
  await page.locator("#dialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("link", { name: "All results" }).click();
  await button("Correct this question").first().click();
  await checkDialog(390);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("combobox", { name: "Correction" })
    .selectOption("credit");
  assert(await button("Apply correction").isDisabled());
  await button("Preview changes").click();
  await page.getByText(/25 marks will change/).waitFor();
  await button("Apply correction").click();
  await page.getByText("Credit", { exact: true }).first().waitFor();
  await button("Correct this question").first().click();
  await page.locator("#dialog input[type=radio]").first().check();
  await button("Preview changes").click();
  await page.getByText(/25 marks will change/).waitFor();
  await button("Apply correction").click();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  await button("Correct this question").first().click();
  await page.getByRole("combobox", { name: "Correction" }).selectOption("omit");
  await button("Preview changes").click();
  await page.getByText(/0 marks will change/).waitFor();
  await button("Apply correction").click();
  await page.getByText("Left out", { exact: true }).waitFor();
  await english(page, browser, origin, group, teacher, agent);
  await button("Sign out").click();
  await button("Forgot password?").click();
  await fill(login);
  await button("Send recovery email").click();
  await page.getByText(/verified email/).waitFor();
  await page.goto("about:blank");
  await mail("reset");
  await fill({ password: pass + "2" });
  await button("Save password").click();
  await button("Sign in").waitFor();
  await fill({ ...login, password: pass + "2" });
  await button("Sign in").click();
  await button("Teach").waitFor();
  assert.equal(
    (
      await page.request.get(origin + "/api/v1/me", { headers: agent })
    ).status(),
    401,
  );
  await button("Results").first().click();
  await page.locator("#dialog .stack button").first().click();
  await page.locator("#dialog .reviewLine").first().waitFor();
  await button("Done").click();
  await button("Archive").first().click();
  await page.locator("#dialog").getByRole("button", { name: "Archive" }).click();
  const archived = page.locator("details").filter({hasText:"Archived classes"}).last();
  await archived.locator("summary").first().click();
  await archived.getByRole("button", { name: "Results" }).click();
  await page.locator("#dialog .stack button").first().click();
  await page.locator("#dialog .reviewLine").first().waitFor();
  await button("Done").click();
  await button("Reopen").first().click();
  await page.locator("#dialog").getByRole("button", { name: "Reopen" }).click();
  await button("Archive").first().waitFor();
  console.log("Archived class results and reopening passed.");
  await page.getByText("Math standards", {exact:true}).click();
  await page.getByLabel("State for mathematics").selectOption("TX");
  await button("Install standards").click();
  await page.getByText("1081 math standards installed for Texas.").waitFor();
  console.log("Math state selection and installation passed.");
  await page.getByText("Administrators", {exact:true}).click();
  await button("Invite administrator").click();
  await page.locator("#dialog").getByLabel("Full name").fill("Taylor Example");
  await page.locator("#dialog").getByLabel("Username").fill("taylor");
  await button("Create invitation").click();
  await page.locator(".inviteSlip").getByText("Taylor Example").waitFor();
  await button("Hide invitations").click();
  await page.locator("summary").filter({ hasText: "Student records" }).click();
  await page
    .getByRole("combobox", { name: "Student record", exact: true })
    .selectOption({ index: 1 });
  await button("Review export").click();
  const downloaded = page.waitForEvent("download");
  await button("Download records").click();
  const file = await downloaded;
  assert.equal(file.suggestedFilename(), "open-quiz-records.html");
  const copy = await (
    await import("node:fs/promises")
  ).readFile(await file.path(), "utf8");
  assert.match(copy, /Student 1/);
  assert(!copy.includes("secret_hash") && !copy.includes("<script"));
  await button("Review student deletion").click();
  await page.getByText(/operator must confirm/).waitFor();
  assert(await button("Permanently delete").isDisabled());
  await button("Cancel").click();
  await button("Review student deletion").click();
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await button("Permanently delete").click();
  await page.getByText("24 students", { exact: true }).first().waitFor();
  console.log(
    "Administrator export, cancel, typed confirmation and deletion passed.",
  );
  await page.locator("summary").filter({ hasText: "Student records" }).click();
  await page.getByRole("combobox", { name: "Class work" }).selectOption(group);
  await button("Review class deletion").click();
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await button("Permanently delete").click();
  await page.getByText("Class work deleted.", { exact: true }).waitFor();
  await page.getByText("24 students", { exact: true }).first().waitFor();
  await button("Import roster").click();
  await page.locator("#dialog input[type=file]").first().setInputFiles({
    name: "list.csv", mimeType: "text/csv",
    buffer: Buffer.from("name,class,id\nCasey Sample,Blue Group,casey\nNo Class"),
  });
  await button("Preview").click();
  await page.getByText(/Skipped list.csv line 3/).waitFor();
  await button("Apply import").click();
  await page.getByText("Roster imported.").waitFor();
  // Apply once without deciding, then decline on the identical second import.
  for (const stage of ["defer", "keep", "check"]) {
    await button("Import roster").click();
    await page.locator("#dialog input[type=file]").first().setInputFiles({
      name: "list.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("name,class,id\nCasey Sample,Green Group,casey"),
    });
    await button("Preview").click();
    await page.locator("#dialog").getByText(/Adding 0 people/).waitFor();
    const choice = page.getByRole("combobox", {
      name: /Also withdraw from Blue Group/,
    });
    if (stage === "check") {
      assert.equal(await choice.count(), 0);
      await button("Cancel").click();
    } else {
      assert.equal(await choice.inputValue(), "");
      if (stage === "keep") await choice.selectOption("keep");
      await button("Apply import").click();
      await page.locator("#dialog").waitFor({ state: "hidden" });
      await page.getByText("Roster imported.").waitFor();
    }
  }
  console.log("Deferred move returned and Keep enrolled was remembered.");
  await button("Import teachers").click();
  await page
    .locator("dialog textarea")
    .fill("Fin Green\nLee Lane\nKit Star\nEm Fox");
  await button("Import").click();
  await button("Invite all without a login").click();
  await button("Print invitations").waitFor();
  const slips = page.locator(".inviteSlip");
  assert.equal(await slips.count(), 4);
  for (let i = 0; i < 4; i++) {
    const activationCode = await slips.nth(i).locator("code").innerText();
    const username = await slips.nth(i).locator("strong").last().innerText();
    const teacherPage = await browser.newPage({ ignoreHTTPSErrors: true });
    teacherPage.setDefaultTimeout(5000);
    await teacherPage.goto(origin);
    await teacherPage.getByText("Activate a staff account").click();
    await teacherPage.locator("[name=activationCode]").fill(activationCode);
    await teacherPage.locator("[name=password]").fill(pass);
    await teacherPage.getByRole("button", { name: "Activate account" }).click();
    await teacherPage.getByText("Sign out").click();
    for (const [k, v] of Object.entries({
      schoolCode: login.schoolCode,
      username,
      password: pass,
    }))
      await teacherPage.locator("[name=" + k + "]").fill(v);
    await teacherPage
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await teacherPage.getByText("My classes").waitFor();
    await teacherPage.close();
  }
  await button("Hide invitations").click();
  await page.getByText("Active", { exact: true }).first().waitFor();
  assert.equal(await page.locator(".inviteSlip code").count(), 0);
  console.log(
    "Four teachers imported, invited, activated and signed in via screens.",
  );
  console.log(
    "Passed local email, school setup, 25 learners, card PDF, teacher agent authoring, class assignment, password recovery and agent revocation.",
  );
} finally {
  await browser.close();
  app.close();
  smtp.close();
  await pool.end();
}
