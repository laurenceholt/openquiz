// Run with node school-ts/tests/docker-school.mjs on a local Docker engine.
// A unique project, database and browser profile. No school credentials required.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "oq-compose-"));
const project = "oq-check-" + randomBytes(8).toString("hex");
const other = project + "-restore";
const password = randomBytes(24).toString("hex");
const account = {
  school: "Maple Grove",
  schoolCode: "maple",
  name: "Lee Hill",
  username: "lee",
  password,
};
async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = String(server.address().port);
  server.close();
  return port;
}
const port = await freePort(),
  secondPort = await freePort();
const origin = "http://127.0.0.1:" + port;
const env = {
  ...process.env,
  COMPOSE_FILE: "compose.yaml",
  COMPOSE_PROJECT_NAME: project,
  OQ_PORT: port,
  OQ_PUBLIC_ORIGIN: origin,
  COMPOSE_ENV_FILES: "/dev/null",
  OQ_BACKUP_DIR: scratch,
};
function run(program, args, vars = env) {
  return execFileSync(program, args, {
    cwd: root,
    env: vars,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  }).trim();
}
const compose = (...args) => run("docker", ["compose", ...args]);
const sql = (statement) =>
  compose(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "postgres",
    "-d",
    "openquiz",
    "-Atc",
    statement,
  );
async function ready(address) {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(address)).ok) return;
    } catch {}
    await delay(250);
  }
  throw Error("School did not start");
}
async function login(page, url) {
  await page.goto(url);
  await page.locator('[name="schoolCode"]').fill(account.schoolCode);
  await page.locator('[name="username"]').fill(account.username);
  await page.locator('[name="password"]').fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText("Sign out", { exact: true }).first().waitFor();
  await page.reload();
  await page.getByText("Sign out", { exact: true }).first().waitFor();
}
let browser;
try {
  compose("up", "-d", "--build");
  await ready(origin);
  assert.equal(sql("SELECT count(*) FROM organization"), "0");
  assert.equal(
    sql("SELECT has_table_privilege('oq_web','oq_migrations','UPDATE')"),
    "f",
  );
  assert.equal(
    sql("SELECT has_schema_privilege('oq_web','public','CREATE')"),
    "f",
  );
  assert.equal(compose("port", "web", "8766"), "127.0.0.1:" + port);
  assert.equal(compose("exec", "-T", "web", "id", "-u"), "1000");
  const code = compose("exec", "-T", "web", "cat", "/tmp/setup-code");
  const post = (data, from = origin) =>
    fetch(origin + "/setup", {
      method: "POST",
      headers: { "content-type": "application/json", origin: from },
      body: JSON.stringify(data),
    }).then((response) => response.status);
  assert.equal(await post(account), 403);
  assert.equal(
    await post({ ...account, code }, "https://example.invalid"),
    403,
  );
  assert.equal(await post({ ...account, code, password: "short" }), 422);
  assert.equal(await post({ ...account, code, school: "x".repeat(9000) }), 413);
  assert.equal(sql("SELECT count(*) FROM organization"), "0");
  console.log(
    "Private runtime, empty school, setup authorization and validation passed.",
  );
  browser = await chromium.launch({
    executablePath: process.env.OPENQUIZME_HEADLESS_SHELL,
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  for (const width of [375, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    assert.ok(
      await page.evaluate(
        () =>
          document.body.scrollWidth <= innerWidth &&
          document.querySelector("img").naturalWidth > 0,
      ),
    );
  }
  for (const [key, value] of Object.entries({
    ...account,
    code,
    confirm: password,
  })) {
    await page.locator('[name="' + key + '"]').fill(value);
  }
  await page.getByRole("button", { name: "Create school" }).click();
  await page.getByRole("heading", { name: "Your school is ready" }).waitFor();
  assert.equal(await post({ ...account, code }), 404);
  assert.equal(sql("SELECT count(*) FROM organization"), "1");
  assert.ok(!compose("logs", "web", "migrate").includes(code));
  assert.ok(!compose("logs", "web", "migrate").includes(password));
  await login(page, origin);
  console.log(
    "Desktop and phone setup layout, single use, administrator sign-in and session reload passed.",
  );
  compose("restart", "web");
  await ready(origin);
  assert.equal(await post({ ...account, code }), 404);
  await login(await browser.newPage(), origin);
  console.log("Restart preserved the school and kept setup closed.");
  const archive = run("./school", ["backup"]);
  assert.equal(statSync(archive).mode & 0o777, 0o600);
  assert.equal(readFileSync(archive).subarray(0, 5).toString(), "PGDMP");
  run("./school", ["upgrade"]);
  await ready(origin);
  await login(await browser.newPage(), origin);
  run("./school", ["restore", archive, other, secondPort]);
  const restored = "http://127.0.0.1:" + secondPort;
  await ready(restored);
  await login(await browser.newPage(), restored);
  assert.throws(() => run("./school", ["restore", archive, other, secondPort]));
  assert.equal(sql("SELECT count(*) FROM organization"), "1");
  console.log(
    "Private backup, upgrade, restore into a fresh project, sign-in and overwrite refusal passed.",
  );
} catch (e) {
  // Keep form values, credentials and subprocess output out of CI logs.
  console.error(
    e.name,
    e.stack
      ?.split("\n")
      .filter((line) => line.includes("docker-school.mjs:"))
      .join("\n"),
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const id of [other, project])
    compose("-p", id, "down", "--volumes", "--rmi", "local");
  rmSync(scratch, { recursive: true, force: true });
}
