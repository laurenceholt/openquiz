import { mkdir, copyFile, writeFile } from "node:fs/promises";
import { schoolMatches } from "./origins.mjs";
const targets = {
  extension: schoolMatches(process.env.OQ_FOCUS_ORIGINS),
  lab: ["http://127.0.0.1/_open-quiz-focus/*"],
};
for (const [target, matches] of Object.entries(targets)) {
  const dest = "dist/" + target;
  await mkdir(dest, { recursive: true });
  if (target === "lab")
    for (const file of ["player.js", "worker.js", "rules.js"]) {
      await copyFile("dist/extension/" + file, dest + "/" + file);
    }
  const manifest = {
    manifest_version: 3,
    minimum_chrome_version: "120",
    name: "Open Quiz Focus",
    description:
      "Opt in to a short, focused session while answering an Open Quiz assignment.",
    version: "0.1.0",
    permissions: ["declarativeNetRequest", "alarms", "storage"],
    background: { service_worker: "worker.js", type: "module" },
    action: { default_title: "End Open Quiz focus" },
    content_scripts: [{ matches, js: ["player.js"], run_at: "document_idle" }],
  };
  await writeFile(
    dest + "/manifest.json",
    JSON.stringify(manifest, null, 2) + "\n",
  );
}
