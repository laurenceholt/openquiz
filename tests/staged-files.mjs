// Compare a built public directory with a saved Netlify listSiteFiles response.
// This test is offline. See school-ts/README.md for how to obtain the manifest.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

const [, , directory, manifest] = process.argv;
assert(
  directory && manifest,
  "Supply the staged public directory and file list",
);
const root = resolve(directory);
const files = JSON.parse(await readFile(manifest, "utf8"));
assert(Array.isArray(files) && files.length, "Expected a Netlify file list");
const deploy = files[0].deploy_id;
assert(
  deploy && files.every((f) => f.deploy_id === deploy),
  "Mixed deployments",
);

// Netlify lists paths in lowercase and includes private build metadata.
const expected = new Map();
for (const { path, sha, size } of files) {
  if (path.startsWith("/.netlify/internal/") || path === "/netlify.toml")
    continue;
  const key = path.toLowerCase();
  assert(!expected.has(key), `Duplicate published path: ${key}`);
  expected.set(key, { sha, size });
}
assert(expected.has("/index.html"), "Missing published index.html");
const seen = new Set();
const errors = [];
for (const entry of await readdir(root, {
  recursive: true,
  withFileTypes: true,
})) {
  if (entry.isDirectory()) continue;
  const filename = join(entry.parentPath, entry.name);
  assert(entry.isFile(), `Unexpected non-file: ${filename}`);
  const path = "/" + relative(root, filename).split(sep).join("/");
  // These two files configure routing and headers and are consumed at deploy.
  if (path === "/_headers" || path === "/_redirects") continue;
  const key = path.toLowerCase();
  assert(!seen.has(key), `Staged paths differ only in case: ${path}`);
  seen.add(key);
  const published = expected.get(key);
  if (!published) {
    errors.push(`Only in staged build: ${path}`);
    continue;
  }
  const bytes = await readFile(filename);
  const sha = createHash("sha1").update(bytes).digest("hex");
  if (bytes.length !== published.size || sha !== published.sha)
    errors.push(`Different content: ${path}`);
}
for (const path of expected.keys())
  if (!seen.has(path)) errors.push(`Missing from staged build: ${path}`);
if (errors.length) {
  console.error(errors.sort().join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Matched all ${expected.size} public files in deploy ${deploy}.`);
}
