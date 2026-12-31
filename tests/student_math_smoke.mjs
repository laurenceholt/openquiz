// Local fixtures are injected by student_math_smoke.py. Exercise the real
// assignment view with an in-memory, read-only delivery adapter.
import { studentPage } from "/tour/student.js";

const summary = { width: window.innerWidth, checked: 0, issues: [] };
const main = document.getElementById("main");
main.setAttribute("aria-busy", "false");

async function check(item) {
  const test = (condition, message) => {
    if (!condition) summary.issues.push(item.id + ": " + message);
  };
  const task = {
    id: "demo",
    mode: "practice",
    title: "Math practice",
    maxAttempts: 1,
    answeredCount: 0,
    itemCount: 1,
    items: [item],
    responses: [],
    drafts: [],
  };
  const abort = new AbortController();
  const ctx = {
    base: "#student",
    section: { id: "demo" },
    root: "/class",
    page: "practice",
    detail: "demo",
    signal: abort.signal,
    delivery: true,
    async call(path, method = "GET") {
      if (method === "GET" && path.startsWith("/class/practice?")) return { data: [task] };
      if (method === "GET" && path === "/class/practice/demo") return task;
      throw new Error("Unexpected player request");
    },
  };
  try {
    main.replaceChildren(await studentPage(ctx));
    await document.fonts.load('16px Onest');
    const form = main.querySelector("form.player");
    const body = form.querySelector(".richQuestion");
    const bounds = () => {
      test(document.documentElement.scrollWidth <= window.innerWidth + 1, "page overflow");
      test(form.scrollWidth <= form.clientWidth + 1, "player overflow");
      test(body.scrollWidth <= body.clientWidth + 1, "question overflow");
    };
    test(form.querySelector("legend")?.textContent.trim(), "missing group name");
    test(form.querySelector("[role='alert']"), "no announcement region for errors");
    test(form.querySelector("button[type='submit']")?.textContent.trim(), "unnamed submit button");
    const inputs = [...form.querySelectorAll("input")];
    test(inputs.length > 0, "no answer control");
    for (const input of inputs) {
      test(!input.disabled && input.tabIndex >= 0, "answer control not focusable");
      test(input.getAttribute("aria-label") || input.labels[0]?.textContent.trim(), "unnamed answer");
      const target = input.closest("label").getBoundingClientRect();
      test(target.height >= 40 && target.width >= 40, "small touch target");
    }
    for (const math of form.querySelectorAll("math")) {
      test(math.namespaceURI === "http://www.w3.org/1998/Math/MathML", "non-native math");
      const size = parseFloat(getComputedStyle(math).fontSize);
      const rect = math.getBoundingClientRect();
      test(size >= 16 && rect.height > 0 && rect.width > 0, "unreadable math (" + size + " px)");
      if (math.getAttribute("display") === "block") {
        const row = math.firstElementChild;
        const port = math.closest(".figureScroll") || body;
        const edge = port.getBoundingClientRect();
        test(row.getBoundingClientRect().left >= edge.left - 1, "left side of equation clipped");
        if (port.scrollWidth > port.clientWidth + 1) {
          test(
            port.tabIndex === 0 && port.getAttribute("aria-label"),
            "scrollable math not keyboard labeled",
          );
          port.scrollLeft = port.scrollWidth;
        }
        test(row.getBoundingClientRect().right <= edge.right + 1, "right side of equation clipped");
      }
    }
    if (item.id === "coordinatePlane") test(body.querySelector("math"), "missing inline math");
    if (item.id === "fractionModel" || item.id === "numberLine") {
      test(form.querySelectorAll("mfrac").length === 4, "unstacked option fractions");
    }
    for (const table of form.querySelectorAll("table")) {
      test(table.querySelector('th[scope="col"]') && table.querySelector('th[scope="row"]'), "header scope");
      test(
        getComputedStyle(table.querySelector("tr:last-child td")).borderBottomWidth !== "0px",
        "missing border",
      );
      const port = table.closest(".figureScroll");
      if (port.scrollWidth > port.clientWidth + 1) {
        test(port.tabIndex === 0 && port.getAttribute("aria-label"), "scrollable table not keyboard labeled");
        port.scrollLeft = port.scrollWidth;
        test(
          port.scrollLeft > 0 &&
            table.getBoundingClientRect().right <= port.getBoundingClientRect().right + 1,
          "table end clipped",
        );
      }
    }
    if (item.id === "table") {
      test(body.querySelector("caption")?.textContent === "Team miles", "missing caption");
      test(body.querySelector("mfrac"), "unstacked table fraction");
    } else {
      const img = body.querySelector("img");
      await img.decode();
      if (item.id === "image") {
        test(
          img.src.startsWith("data:image/png;base64,") && img.alt === "A rectangle.",
          "wrong embedded image",
        );
      } else {
        test(img.src.startsWith("data:image/svg+xml;"), "wrong diagram source");
      }
      test(
        img.alt.trim() && img.naturalWidth > 0 && img.clientHeight > 0,
        "missing image or text alternative",
      );
      const port = img.closest(".diagramViewport");
      const zoom = body.querySelector(".diagramScale");
      test(img.clientWidth <= port.clientWidth + 1, "clipped diagram");
      if (window.innerWidth <= 390 || img.clientWidth < img.naturalWidth) {
        test(
          zoom.getAttribute("role") === "button" && zoom.tabIndex === 0 && zoom.clientHeight >= 36,
          "inaccessible zoom",
        );
        zoom.focus();
        const key = (k) => zoom.dispatchEvent(new KeyboardEvent("keydown", { key: k, cancelable: true }));
        key("Enter");
        test(
          zoom.getAttribute("aria-pressed") === "true" && img.clientWidth >= img.naturalWidth,
          "zoom to full resolution failed",
        );
        test(port.tabIndex === 0 && port.getAttribute("aria-label"), "enlarged diagram not keyboard labeled");
        key("ArrowRight");
        test(port.scrollLeft > 0, "cannot pan from zoom control");
        key("ArrowLeft");
        test(port.scrollLeft === 0, "cannot return to left edge");
        port.scrollLeft = port.scrollWidth;
        test(
          port.scrollLeft > 0 && img.getBoundingClientRect().right <= port.getBoundingClientRect().right + 1,
          "cannot reach right edge",
        );
        bounds();
        key(" ");
        test(zoom.getAttribute("aria-pressed") === "false" && port.scrollLeft === 0, "fit diagram failed");
      }
    }
    bounds();
    summary.checked++;
  } finally {
    abort.abort();
  }
}

for (const item of questions) {
  try {
    await check(item);
  } catch (error) {
    summary.issues.push(item.id + ": " + error.message);
  }
}
const report = document.createElement("pre");
report.id = "result";
report.textContent = JSON.stringify(summary);
document.body.replaceChildren(report);
