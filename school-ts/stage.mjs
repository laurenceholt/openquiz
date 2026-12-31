// Build a new, dedicated Netlify worktree. Only the built site directory is public.
// Keep the separate walkthrough and optional private content out of school builds.
import { migrationFiles } from "./src/migrations.mjs";
import { fileURLToPath } from "node:url";
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
if (!process.argv[2])
  throw Error("Choose a separate private staging directory");
const dir = resolve(process.argv[2]);
if (dir.startsWith(root) || dir === resolve(root))
  throw Error("Use a separate private staging directory");
const sources = await migrationFiles(join(root, "migrations"));
const copy = async (src, dst = src) => {
  await mkdir(join(dir, dst, ".."), { recursive: true });
  await copyFile(join(root, src), join(dir, dst));
};
for (const file of ["netlify.toml", "package.json", "package-lock.json"])
  await copy("school-ts/" + file, file);
for (const file of [
  "school-ts/build.mjs",
  "independent-bank/adapter.ts",
  "guard/lab/index.html",
  "NOTICE.md",
  "LICENSE",
  "docs/openapi.json",
  "docs/admin-agent-openapi.json",
  "docs/agent-openapi.json",
])
  await copy(file);
for (const name of [
  "school-ts/src",
  "school-ts/browser",
  "school-ts/netlify/functions",
  "examples/tour",
]) {
  await cp(join(root, name), join(dir, name), {
    recursive: true,
    filter: (p) => !p.endsWith(".test.ts") && !p.endsWith("/parity.ts"),
  });
}
const migration = join(dir, "netlify/database/migrations/0001_foundation");
await mkdir(migration, { recursive: true });
const sql = await Promise.all(
  sources
    .filter((f) => /^\d+_.+\.sql$/.test(f) && parseInt(f, 10) <= 12)
    .sort()
    .map((f) => readFile(join(root, "migrations", f), "utf8")),
);
await writeFile(join(migration, "migration.sql"), sql.join(""));

// Preserve the foundation and the existing migration numbers.
for (const name of sources
  .filter((f) => /^\d+_.+\.sql$/.test(f) && parseInt(f, 10) > 12)
  .sort()) {
  await copy(
    "migrations/" + name,
    "netlify/database/migrations/" +
      name.slice(0, -4).replace(/^\d+/, (n) => n.padStart(4, "0")) +
      "/migration.sql",
  );
}
