import {
  readFile,
  writeFile,
  copyFile,
  mkdir,
  rm,
  readdir,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const publicDir = path.join(root, "school-ts/public");
const pages = path.join(root, "examples/tour");
const target = path.join(publicDir, "tour");
await rm(publicDir, { recursive: true, force: true });
await mkdir(target, { recursive: true });
const assets = [
  "style.css",
  "tour.js",
  "phone.js",
  "ui.js",
  "admin.js",
  "teacher.js",
  "student.js",
  "grid.js",
  "player.js",
  "speech.js",
  "compose.js",
  "coach.js",
  "content.js",
  "latex.js",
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
];
for (const asset of assets)
  await copyFile(path.join(pages, asset), path.join(target, asset));
await copyFile(
  path.join(pages, "school.js"),
  path.join(target, "transport.js"),
);
const mathDir = path.dirname(fileURLToPath(import.meta.resolve("mathlive")));
await copyFile(
  path.join(mathDir, "mathlive.min.mjs"),
  path.join(target, "mathlive.js"),
);
await copyFile(
  path.join(mathDir, "LICENSE.txt"),
  path.join(target, "MathLive-LICENSE.txt"),
);
for (const file of await readdir(path.join(mathDir, "fonts"))) {
  if (/^KaTeX_[a-zA-Z0-9_-]+\.woff2$/.test(file))
    await copyFile(path.join(mathDir, "fonts", file), path.join(target, file));
}
for (const file of ["editor.js", "try-math.js", "authorize.js", "KaTeX-LICENSE.txt"]) {
  await copyFile(
    path.join(root, "school-ts/browser", file),
    path.join(target, file),
  );
}
const html = (await readFile(path.join(pages, "index.html"), "utf8"))
  .replace('<html lang="en">', '<html lang="en" data-journal="v1">')
  .replace("Switch demo role", "Account controls")
  .replace("Local demo", "School edition")
  .replace("Reset school", "")
  .replace("Local build", "")
  .replace("<!-- credits -->", '<a href="/credits.txt">Source credits</a>');
await writeFile(path.join(publicDir, "index.html"), html);
await writeFile(
  path.join(publicDir, "math-entry.html"),
  html
    .replace('src="/tour/tour.js"', 'src="/tour/try-math.js"')
    .replace('href="#teacher"', 'href="/"')
    .replace(
      "<title>Open Quiz</title>",
      "<title>Math keypad · Open Quiz</title>",
    )
    .replace("Opening your school…", "Opening the keypad…")
    .replace("School edition", "Math keypad"),
);
await writeFile(
  path.join(publicDir, "credits.txt"),
  (await readFile(path.join(root, "NOTICE.md"), "utf8")) +
    "\nOnest font license at /tour/onest-LICENSE.txt\nMathLive (MIT) at /tour/MathLive-LICENSE.txt\nKaTeX fonts (OFL) at /tour/KaTeX-LICENSE.txt\n",
);
await writeFile(
  path.join(publicDir, "_headers"),
  `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
  Cache-Control: private, no-store
  X-Robots-Tag: noindex, nofollow
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=()
`,
);
await writeFile(
  path.join(publicDir, "robots.txt"),
  "User-agent: *\nDisallow: /\n",
);

// The optional local Focus lab is served with the same strict site CSP.
const lab = await readFile(path.join(root, "guard/lab/index.html"), "utf8");
let focus = lab;
for (const [tag, filename, reference] of [
  ["style", "focus.css", '<link rel="stylesheet" href="/focus.css">'],
  ["script", "focus.js", '<script src="/focus.js" defer></script>'],
]) {
  const match = focus.match(
    new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">"),
  );
  if (!match) throw new Error("Missing Focus lab " + tag);
  await writeFile(path.join(publicDir, filename), match[1]);
  focus = focus.replace(match[0], reference);
}
await writeFile(path.join(publicDir, "focus.html"), focus);
