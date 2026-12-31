import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { chromium } from "playwright-core";

async function local(handle) {
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (
      req.headers.host !== "127.0.0.1:" + server.address().port ||
      req.method !== "GET"
    ) {
      res.writeHead(400).end();
      return;
    }
    res.end(handle(req.url));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    close: () => server.close(),
  };
}
const placeholder =
  "<title>Other tab</title><h1>Test page</h1><p>This is a local stand-in for another website. Return to the quiz tab.</p>";
export async function launch(headless = true) {
  const template = await readFile(
    new URL("./index.html", import.meta.url),
    "utf8",
  );
  const other = await local(() => placeholder);
  const quiz = await local((path) =>
    path === "/_open-quiz-focus/"
      ? template.replace("about:blank#pretend-search", other.origin + "/search")
      : placeholder,
  );
  const close = () => {
    other.close();
    quiz.close();
  };
  const folder = fileURLToPath(new URL("../dist/lab", import.meta.url));
  try {
    // Empty userDataDir creates an isolated throwaway profile in Chrome for Testing.
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless,
      viewport: null,
      args: [
        "--disable-extensions-except=" + folder,
        "--load-extension=" + folder,
      ],
    });
    context.on("close", close);
    const page = context.pages()[0];
    const url =
      quiz.origin + "/_open-quiz-focus/#student/test/class/practice/demo";
    await page.goto(url);
    return { page, context, url, other: other.origin };
  } catch (error) {
    close();
    throw error;
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { context } = await launch(false);
  console.log("Close the test window when finished.");
  await once(context, "close");
}
