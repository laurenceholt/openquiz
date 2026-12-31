import { mathSubject, passageText, questionParts, stackedText } from "./content.js";
export const byId = (id) => document.getElementById(id);

// Add user and item text through DOM text nodes throughout the application.
export function h(tag, attrs, ...parts) {
  const el = document.createElement(tag);
  if (typeof attrs === "string") el.className = attrs;
  else
    for (const [key, value] of Object.entries(attrs || {})) {
      if (key.startsWith("aria-") || key === "role" || key === "for")
        el.setAttribute(key, String(value));
      else el[key] = value;
    }
  el.append(...parts.flat(Infinity).filter((x) => x !== false && x != null));
  return el;
}
const glyphs = {
  phone:
    "M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1M10 18h4",
  refresh:
    "M20 6v5h-5M4 18v-5h5M5 9a7.5 7.5 0 0 1 14.8.5M19 15a7.5 7.5 0 0 1-14.8-.5",
  plus: "M12 5v14M5 12h14",
  next: "m9 6 6 6-6 6",
  back: "M20 12H4m6-6-6 6 6 6",
  down: "m6 9 6 6 6-6",
  check: "m4 12 5 5 11-11",
  close: "M6 6l12 12M18 6 6 18",
  list: "M10 6h11M10 12h11M10 18h11M4 6h1M4 12h1M4 18h1",
  book: "M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14",
  paper: "M6 3h9l4 4v14H5V3h1m8 0v5h5m-10 4h6M9 16h4",
  teacher:
    "M3 4h18v12H11M15 8h2M11 12h6M2 21v-2a4 4 0 0 1 8 0v2M9 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  admin: "m2 8 10-5 10 5v2H2zM5 13v6M12 13v6m7-6v6M2 21h20",
  student: "m2 9 10-5 10 5-10 5L2 9m4 3v5c3 3 9 3 12 0v-5m4-3v7",
  people:
    "M2 20a6 5 0 0 1 12 0M11.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 5a3 3 0 1 1 0 6m1 4q5 0 5 5",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  calendar: "M4 5h16v16H4V5m0 5h16M8 3v4m8-4v4",
  spark:
    "M10 3c0 6-2 9-8 9 6 0 8 3 8 9 0-6 2-9 8-9-6 0-8-3-8-9M19 2v5m-2.5-2.5h5M19 17v4m-2-2h4",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0m-2 6 6 6",
  edit: "m4 16 12-12 4 4L8 20l-5 1zm10-10 4 4",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
};
export function icon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, v);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", glyphs[name]);
  svg.append(path);
  return svg;
}
export const many = (n, label) => n + " " + label + (n === 1 ? "" : "s");
export const nameSort = (a, b) =>
  (a.displayName || a.title).localeCompare(b.displayName || b.title);
export const itemLabels = {
  MultipleChoice: "Single choice",
  MultipleResponse: "Select all",
  ShortAnswer: "Short answer",
  WrittenResponse: "Written response",
  Matching: "Matching",
};
export function dateLabel(value) {
  return value
    ? new Date(value).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(new Date(value).getFullYear() !== new Date().getFullYear()
          ? { year: "numeric" }
          : {}),
      })
    : "";
}
export const due = (value) =>
  value ? "Due " + dateLabel(value) : "No due date";
export const byRecent = (a, b) => b.createdAt.localeCompare(a.createdAt);
export const button = (label, action, style = "btn", glyph) =>
  h(
    "button",
    { className: style, type: "button", onclick: action },
    glyph && icon(glyph),
    label,
  );
export const link = (target, children, style = "") =>
  h("a", { className: style, href: target }, children);
export const back = (target, label) =>
  link(target, [icon("back", 16), label], "back");
export const pill = (str, tone = "") => h("span", "pill " + tone, str);
export const heading = (title, sub, action) =>
  h(
    "div",
    "pagehead",
    h("div", "", h("h1", "", title), sub && h("p", "muted", sub)),
    action,
  );
export const empty = (title, hint) =>
  h("div", "empty", h("strong", "", title), hint && h("p", "muted", hint));
export function avatar(name) {
  const color = [...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 5;
  return h(
    "span",
    { className: "avatar tone" + color, "aria-hidden": true },
    name
      .split(" ")
      .slice(0, 2)
      .map((s) => s[0])
      .join(""),
  );
}
export function message(text = "", bad = false) {
  const box = byId("message");
  box.hidden = !text;
  if (text) {
    box.className = bad ? "warning" : "success";
    const close = button("", () => message(), "plain", "close");
    close.setAttribute("aria-label", "Dismiss");
    box.replaceChildren(h("span", "", text), close);
    if (bad) box.scrollIntoView({ block: "nearest" });
  }
}
export function guarded(action) {
  return async (e) => {
    e.preventDefault();
    const element = e.currentTarget;
    if (element.dataset.busy) return;
    element.dataset.busy = "true";
    const trigger = e.submitter || element;
    trigger.disabled = true;
    try {
      await action(e);
    } catch (error) {
      const dlg = byId("dialog");
      if (dlg.open)
        dlg.querySelector('[role="alert"]').textContent = error.message;
      else message(error.message, true);
    } finally {
      delete element.dataset.busy;
      trigger.disabled = false;
    }
  };
}
export function showDialog(title, content, okLabel, confirm, danger = false) {
  const dialog = byId("dialog");
  const close = button("", () => dialog.close(), "plain", "close");
  close.setAttribute("aria-label", "Close");
  const ok = button(
    okLabel,
    guarded(async () => {
      await confirm();
      dialog.close();
    }),
    danger ? "btn danger" : "btn",
  );
  dialog.replaceChildren(
    h("div", "between", h("h2", { id: "dialogTitle" }, title), close),
    content,
    h("p", { className: "error", role: "alert" }),
    h(
      "div",
      "actions",
      button("Cancel", () => dialog.close(), "btn secondary"),
      ok,
    ),
  );
  dialog.showModal();
  return ok;
}
// Preserve the HTTP status even when a temporary gateway error returns HTML.
export async function apiResult(response) {
  if (response.ok) return response.json();
  const data = await response.json().catch(() => null);
  throw Object.assign(new Error(data?.detail || "Please try again."), {
    status: response.status,
  });
}
export async function all(call, path) {
  let cursor,
    values = [];
  do {
    const r = await call(
      path +
        (path.includes("?") ? "&" : "?") +
        "limit=200" +
        (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    values.push(...r.data);
    cursor = r.nextCursor;
  } while (cursor);
  return values;
}
export const math = stackedText;
export { mathSubject, passageText };
export const stemText = (item) => questionParts(item, item.stem);

export function questionBody(item) {
  const body = item.layout
    ? h("div", "richQuestion", questionParts(item, item.stem, item.layout.body, true))
    : h("p", "stem", stemText(item));
  if (!item.passage) return body;
  return h("div", "",
    h("details", "readingPreview",
      h("summary", "", "Read passage · " + item.passage.title),
      h("p", { tabIndex: 0 }, passageText(item.passage.text))),
    body,
  );
}
// Use the displayed order, including when a bank uses nonalphabetic IDs.
export function answerLetter(index) {
  let label = "";
  do {
    label = String.fromCharCode(65 + (index % 26)) + label;
    index = Math.floor(index / 26) - 1;
  } while (index >= 0);
  return label;
}
// A bank layout can already have printed answer IDs ("F.", "G.", …).
// Hide them only when the entire choice set follows this convention.
function printedPrefix(parts, key) {
  if (!/^[A-Z]$/.test(key) || !parts?.length) return false;
  const first = parts[0];
  return typeof first === "string"
    ? first.startsWith(key + ". ") || first === key + "."
    : first[0] === "span" &&
        first.length === 3 &&
        first[2]?.trim?.() === key + ".";
}
export function questionLabel(item, key, group = "options") {
  const choices = item.layout?.[group];
  let content = choices?.[key];
  if (
    content &&
    group === "options" &&
    item.itemType !== "Matching" &&
    Object.keys(item.config.options).every((id) =>
      printedPrefix(choices[id], id),
    )
  ) {
    const [prefix, ...parts] = content;
    content =
      typeof prefix === "string" && prefix.length > 2
        ? [prefix.slice(2).trimStart(), ...parts]
        : parts;
  }
  return h(
    "span",
    "richLabel",
    questionParts(item, item.config[group][key], content),
  );
}
export const isMathWriting = item =>
  (item.itemType === "WrittenResponse" || item.config?.allowWorking === true) && mathSubject(item);
export function answerText(item, answer) {
  if (item.itemType === "WrittenResponse" || item.config.input === "text")
    return h("span", "rubricText", isMathWriting(item) ? math(answer) : answer);
  if (typeof answer === "string") return math(answer);
  const { targets } = item.config;
  if (Array.isArray(answer))
    return answer
      .map((key) => {
        const order = item.config.order || Object.keys(item.config.options);
        return h(
          "span",
          "reviewChoice",
          answerLetter(order.indexOf(key)) + ". ",
          questionLabel(item, key),
        );
      })
      .flatMap((s, i) => (i ? [", ", s] : s));
  return (item.config.targetOrder || Object.keys(targets)).map((key) =>
    h(
      "span",
      "matchline",
      questionLabel(item, key, "targets"),
      " → ",
      questionLabel(item, answer[key]),
    ),
  );
}
export function solutionView(item, solution) {
  if (!solution) return null;
  return h("div", "answer",
    solution.answer != null && h("p", "", h("b", "", "Correct answer"), "  ", answerText(item, solution.answer)),
    solution.explanation && h("p", "rubricText", questionParts(item, solution.explanation)),
  );
}
export function workReview(item, working) {
  if (!working) return null;
  return h("div", "answer workReview",
    h("b", "", "Work (unscored)"),
    h("div", "rubricText", item && mathSubject(item) ? math(working) : working),
  );
}
export function answerReview(item, response, n, solution) {
  return h(
    "div",
    "reviewLine",
    h(
      "div",
      "between",
      h("span", "over", "Question " + n),
      !response ? pill("Blank") :
      response.correct == null && item.itemType !== "WrittenResponse" ? pill("Submitted") :
      item.itemType === "WrittenResponse"
        ? pill(response.points == null ? "Waiting for mark" : response.points + " / " + item.config.maxPoints + " points")
        : pill(
        response.correct ? "Correct" : "Incorrect",
        response.correct ? "green" : "red",
      ),
    ),
    questionBody(item),
    h(
      "div",
      "answer",
      h("b", "", "Answer"),
      "  ",
      !response ? "No answer" : response.answer == null ? "Credit awarded by teacher" : answerText(item, response.answer),
    ),
    workReview(item, response?.working),
    solutionView(item, solution),
  );
}
export function studentStatus(task, answers, learnerId) {
  const rows = answers.filter(
    (r) => r.assignmentId === task.id && r.attemptNumber === 1,
  );
  for (const itemId of task.creditedItemIds || []) {
    if (!rows.some((r) => r.itemId === itemId)) rows.push({ itemId, correct: true, points: task.writingPoints?.[itemId] ?? 1, answer: null });
  }
  const pending = rows.some((r) => r.correct == null && r.points == null);
  const score = rows.reduce((sum, r) => sum + (r.points ?? Number(!!r.correct)), 0);
  const total = task.itemIds.reduce((sum, id) => sum + (task.writingPoints?.[id] ?? 1), 0);
  return {
    score,
    answered: rows.length,
    total,
    pending,
    count: task.itemIds.length,
    writing: !!task.writingPoints,
    done: rows.length === task.itemIds.length || !!task.endedLearnerIds?.includes(learnerId),
    rows,
  };
}
export function statusBadge(status) {
  if (!status.total) return pill("No score");
  if (status.pending) return pill("Needs marking");
  return status.done
    ? pill(status.score + " / " + status.total + (status.writing ? " points" : " correct"))
    : status.answered
      ? pill(status.answered + " of " + (status.count ?? status.total) + " done", "started")
      : pill("Not started");
}
