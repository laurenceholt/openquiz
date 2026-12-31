import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { migrate } from "../src/install.ts";
import type { DB } from "../src/core.ts";

async function duplicate(t: import("node:test").TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "oq-duplicate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, "repo", "migrations");
  await mkdir(folder, { recursive: true });
  for (const name of ["032_finish.sql", "032_finish 2.sql"])
    await writeFile(join(folder, name), "SELECT 1;");
  return { dir, folder };
}

const problem =
  /Duplicate migration number 32.*032_finish 2\.sql.*032_finish\.sql/;

test("setup rejects repeated migration numbers before any database access", async (t) => {
  const { folder } = await duplicate(t);
  const db = {
    execute() {
      throw Error("Reached database");
    },
  } as unknown as DB;
  await assert.rejects(migrate(db, pathToFileURL(folder + "/")), problem);
});
test("staging stops on duplicate migration numbers before copying files", async (t) => {
  const { dir } = await duplicate(t);
  const school = join(dir, "repo", "school-ts");
  await mkdir(school);
  await symlink(
    new URL("../src/", import.meta.url),
    join(school, "src"),
    "dir",
  );
  const script = join(school, "stage.mjs");
  await copyFile(new URL("../stage.mjs", import.meta.url), script);
  const run = spawnSync(process.execPath, [script, join(dir, "out")], {
    encoding: "utf8",
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, problem);
});
