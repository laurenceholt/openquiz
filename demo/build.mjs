// Only the offline version ships the scoring examples. Hosted keys and scoring stay on the server.
const hosted = process.argv.includes("--hosted");
import { readFile, mkdir, writeFile, copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist");
const read = async (path) => readFile(join(root, path), "utf8");
const fixtures = JSON.parse(await read("examples/bank.json"));
const bank = fixtures.map(({ id, itemType, stem, config, standard, grade, rubric }) => ({
  id,
  itemType,
  stem,
  config,
  standard,
  grade,
  rubric,
}));
if (bank.length !== 9) throw new Error("Review the standalone walkthrough fixtures before publishing.");
const school = JSON.parse(await read("examples/school.json"));
const graph = JSON.parse(await read("examples/standards.json"));
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "tour"), { recursive: true });
for (const name of [
  "style.css",
  "open-quiz-site.css",
  "open-quiz-motion.js",
  "open-quiz-logo.svg",
  "hand-1.svg",
  "hand-2.svg",
  "hand-3.svg",
  "hand-4.svg",
  "apple-touch-icon.png",
  "favicon.svg",
  "favicon.ico",
  "onest.woff2",
  "onest-LICENSE.txt",
  "coach.js",
  "phone.js",
  "tour.js",
  "ui.js",
  "admin.js",
  "teacher.js",
  "compose.js",
  "content.js",
  "latex.js",
  "student.js",
  "grid.js",
  "player.js",
  "speech.js",
]) {
  await copyFile(join(root, "examples/tour", name), join(dist, "tour", name));
}
if (hosted) {
  await copyFile(join(root, "hosted/transport.js"), join(dist, "tour/transport.js"));
} else {
  await copyFile(join(root, "demo/room.mjs"), join(dist, "tour/room.mjs"));
  await copyFile(join(root, "demo/transport.mjs"), join(dist, "tour/transport.js"));
  await writeFile(
    join(dist, "tour/sample.js"),
    Object.entries({ bank, graph, school })
      .map(([name, value]) => "export const " + name + " = " + JSON.stringify(value) + ";")
      .join("\n"),
  );
}
const sha = (process.env.COMMIT_REF || "").slice(0, 7);
const version = (process.env.DEPLOY_ID || process.env.DEMO_RELEASE || "").slice(0, 12);
const buildLabel =
  /^[a-f0-9]{7}$/.test(sha) && /^[a-zA-Z0-9-]+$/.test(version)
    ? "GH " + sha + " · NF " + version
    : "Local build";
const index = (await read("examples/tour/index.html"))
  .replace("Local demo", hosted ? "Hosted demo · Sample data only" : "Demo school")
  .replace("Local build", buildLabel)
  .replace('id="reset" hidden', 'id="reset"')
  .replace("<!-- credits -->", '<a href="/credits.txt">Source credits</a>');
await writeFile(join(dist, "index.html"), index);
await writeFile(
  join(dist, "credits.txt"),
  (await read("NOTICE.md")) +
    "\n" +
    (await read("LICENSE")) +
    "\n" +
    [...new Set(Object.values(graph.standards).map((s) => s.attribution))].join("\n"),
);
const headers = await read("demo/_headers");
await writeFile(
  join(dist, "_headers"),
  hosted
    ? headers
        .split("/tour/room.mjs")[0]
        .replace("connect-src 'none'", "connect-src 'self'; img-src 'self' data:")
    : headers,
);
await writeFile(join(dist, "robots.txt"), "User-agent: *\nDisallow: /\n");
