// Optional local integration. Run with a disposable database and an isolated Codex app server.
import { spawn } from "node:child_process";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { DB, database, randomToken, digest } from "../src/core.ts";
import { migrate } from "../src/install.ts";
import { listen } from "../src/local.ts";
const pool = database(process.env.OPENQUIZME_TEST_DATABASE_URL!);
const client = await pool.connect();
const invitation = randomToken();
try {
  await migrate(new DB(client));
  await client.query(
    "INSERT INTO school_invitation(email,token_hash) VALUES('teacher@example.invalid',$1)",
    [digest(invitation)],
  );
} finally {
  client.release();
}
const server = listen(pool, 0);
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address()!.port;
process.env.OQ_PUBLIC_ORIGIN = origin;
const login = {
  username: "sam",
  schoolCode: "elm",
  password: "Made up password for testing!",
};
const school = await fetch(origin + "/api/v1/auth/signup", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    ...login,
    token: invitation,
    school: "Elm",
    title: "Room 5",
    subject: "Math",
    name: "Sam",
  }),
});
assert.equal(school.status, 201);
const user = await school.json();
const folder = await mkdtemp(join(tmpdir(), "oq-codex-"));
const browser = await chromium.launch({
  executablePath: process.env.OPENQUIZME_HEADLESS_SHELL,
});
const proxy = "http://127.0.0.1:9";
let child;
try {
  const teacher = await browser.newPage();
  teacher.setDefaultTimeout(5000);
  await teacher.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await teacher.goto(origin);
  for (const [name, value] of Object.entries(login))
    await teacher.locator("[name=" + name + "]").fill(value);
  await teacher.getByRole("button", { name: "Sign in", exact: true }).click();
  await teacher
    .getByRole("button", { name: "Agent access", exact: true })
    .click();
  const address = await teacher.getByLabel("Connector address").inputValue();
  assert.equal(address, origin + "/mcp");
  await teacher.getByText("Cancel", { exact: true }).click();
  await writeFile(
    join(folder, "config.toml"),
    'mcp_oauth_credentials_store = "file"\n[analytics]\nenabled = false\n[mcp_servers.school]\nurl = "' +
      address +
      '"\n',
  );
  child = spawn("codex", ["app-server"], {
    cwd: folder,
    env: {
      PATH: process.env.PATH,
      HOME: folder,
      CODEX_HOME: folder,
      NO_PROXY: "127.0.0.1,localhost,::1",
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      ALL_PROXY: proxy,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const handlers = new Map();
  let seq = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    const id = m.id ?? m.method;
    if (handlers.has(id)) handlers.get(id)(m);
  });
  function wait(id) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Codex timed out: " + id)),
        14000,
      );
      handlers.set(id, (m) => {
        clearTimeout(timer);
        handlers.delete(id);
        if (m.error)
          reject(
            Error(
              "Codex request failed: " +
                m.error.message.replace(/https?:[^ ]+/g, "[url]"),
            ),
          );
        else resolve(m.result ?? m.params);
      });
    });
  }
  function rpc(method, params) {
    const id = ++seq;
    const p = wait(id);
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    return p;
  }
  await rpc("initialize", {
    clientInfo: { name: "oq_school_check", version: "1.0.0" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write('{"method":"initialized"}\n');
  const { authorizationUrl } = await rpc("mcpServer/oauth/login", {
    name: "school",
    timeoutSecs: 45,
  });
  const url = new URL(authorizationUrl);
  assert.equal(url.origin, origin);
  const callback = new URL(url.searchParams.get("redirect_uri")!);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(callback.hostname));
  console.log(
    "Local Codex OAuth request",
    [...url.searchParams.keys()].join(" "),
  );
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4300);
  await page.route("**/*", (route) =>
    [origin, callback.origin].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  const auth = await page.goto(authorizationUrl);
  assert.equal(auth?.status(), 200);
  for (const [name, value] of Object.entries(login))
    await page.locator("[name=" + name + "]").fill(value);
  await page.getByText("Sign in", { exact: true }).click();
  await page.getByText("Approve connection", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Grant one role").inputValue(), "teacher");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const done = wait("mcpServer/oauthLogin/completed");
  await page.getByText("Approve connection", { exact: true }).click();
  assert.equal((await done).success, true);
  console.log("Codex completed browser approval");
  await rpc("config/mcpServer/reload", {});
  const status = await rpc("mcpServerStatus/list", { serverName: "school" });
  const tools = Object.keys(status.data.find((s) => s.name === "school").tools);
  console.log("Codex discovered", tools.length, "tools");
  assert(
    tools.includes("assign") &&
      tools.includes("request_cards") &&
      !tools.includes("add_teacher"),
  );
  const { thread } = await rpc("thread/start", {
    cwd: folder,
    ephemeral: true,
    sandbox: "read-only",
  });
  const call = (tool: string, args = {}) =>
    rpc("mcpServer/tool/call", {
      threadId: thread.id,
      server: "school",
      tool,
      arguments: args,
    });
  const classes = await call("classes");
  assert.equal(classes.structuredContent.data[0].title, "Room 5");
  const cardRequest = await call("request_cards", {
    classId: classes.structuredContent.data[0].id,
    body: {},
  });
  assert.equal(cardRequest.structuredContent.count, 0);
  console.log("Codex read the class and filed a request using teacher tools.");
  const headers = { authorization: "Bearer " + user.token };
  const grants = await (
    await fetch(origin + "/api/v1/me/agents", { headers })
  ).json();
  assert.equal(grants.data.length, 1);
  assert.equal(grants.data[0].role, "teacher");
  await teacher
    .getByRole("button", { name: "Agent access", exact: true })
    .click();
  const removed = teacher.waitForResponse(
    (r) => r.request().method() === "DELETE",
  );
  await teacher.getByText("Revoke", { exact: true }).click();
  assert.equal((await removed).status(), 204);
  const rejected = await call("classes").then(
    (result) => result.isError === true,
    (err) => /401|auth|revok|Unauthorized|connection closed/i.test(err.message),
  );
  assert.equal(rejected, true);
  console.log("Codex lost access on the next call.");
} finally {
  child?.kill();
  await browser.close();
  server.close();
  await pool.end();
  await rm(folder, { recursive: true, force: true });
}
