import { checkInput as valid, numberAnswer } from "./exact.ts";
import { equivalent } from "./algebra.ts";
import { isMathSubject, latexNode, renderText } from "./latex.ts";
import { renderWidget } from "./widgets.ts";
export { renderWidget, renderText, latexNode };

type Item = {
  stem?: string;
  itemType: string;
  config: Record<string, any>;
  rubric: unknown;
};
const record = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const supportedForms = ["integer", "decimal", "fraction", "mixed"];

function normalizedText(raw: unknown, cfg: Record<string, any>) {
  valid(typeof raw === "string" && [...raw].length <= 256);
  let text = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"');
  if (cfg.exactAccents === false)
    text = text.normalize("NFD").replace(/\p{M}/gu, "");
  valid(text.trim().length > 0);
  return text.normalize("NFC");
}

/** Validate the private key using the same rules as a student's entry. */
export function validateKey(item: Item) {
  const answer =
    item.config.input === "text" && Array.isArray(item.rubric)
      ? item.rubric[0]
      : item.rubric;
  valid(score(item, answer));
}

// Only remove a matching single-letter label from a student's number.
// Leave the original submission intact for drafts, review and regrading.
function numericEntry(raw: unknown, stem?: string) {
  if (!stem || typeof raw !== "string") return raw;
  const label = /^\s*([a-zA-Z])\s*=/.exec(raw);
  if (!label) return raw;
  // Drop LaTeX commands and the English article before a word. Coefficients
  // can touch variables, so a word boundary alone would miss "2x".
  const text = stem
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(
      /\b[aA]\s+(?!(?:and|or|is|in|if|when|plus|minus|times)\b)(?=[a-zA-Z]{2})/gi,
      " ",
    );
  // An adjacent product such as xy, or x used as a multiplication sign,
  // is not evidence of a single named unknown.
  valid(!/\b[a-z]{2,3}\s*=|\d[a-z]{2,3}\b|\d\s+[xX]\s+\d/i.test(text));
  const names = new Set(text.toLowerCase().match(/(?<![a-z])[a-z](?![a-z])/g));
  valid(names.size === 1 && names.has(label[1].toLowerCase()));
  return raw.slice(label[0].length);
}

/** Throws a 422 for malformed input. A valid wrong answer returns false. */
export function score(item: Item, answer: unknown): boolean {
  valid(record(item) && record(item.config));
  const { itemType, config: cfg, rubric: key } = item;
  if (itemType === "MultipleChoice" || itemType === "MultipleResponse") {
    valid(record(cfg.options) && Array.isArray(key) && Array.isArray(answer));
    valid(
      answer.length >= cfg.min &&
        answer.length <= cfg.max &&
        new Set(answer).size === answer.length,
    );
    valid(
      answer.every(
        (v) => typeof v === "string" && Object.hasOwn(cfg.options, v),
      ),
    );
    return answer.length === key.length && answer.every((v) => key.includes(v));
  }
  if (itemType === "Matching") {
    valid(
      record(key) &&
        record(answer) &&
        record(cfg.targets) &&
        record(cfg.options),
    );
    const targets = Object.keys(cfg.targets);
    valid(
      targets.length === Object.keys(answer).length &&
        targets.every(
          (t) =>
            Object.hasOwn(answer, t) &&
            typeof answer[t] === "string" &&
            Object.hasOwn(cfg.options, answer[t]),
        ),
    );
    valid(
      cfg.reuse === true ||
        new Set(Object.values(answer)).size === targets.length,
    );
    return (
      targets.length === Object.keys(key).length &&
      targets.every((t) => answer[t] === key[t])
    );
  }
  valid(itemType === "ShortAnswer");
  if (cfg.input === "text") {
    valid(Array.isArray(key) && key.length > 0 && key.length <= 100);
    const accepted = key.map((s) => normalizedText(s, cfg));
    const raw = normalizedText(answer, cfg);
    return accepted.includes(raw);
  }
  if (cfg.input === "algebra")
    return equivalent(
      { variables: cfg.variables, mode: cfg.mode },
      key,
      answer,
    );
  valid(
    (cfg.input === undefined || cfg.input === "number") &&
      Array.isArray(cfg.forms) &&
      cfg.forms.every(
        (v: unknown) => typeof v === "string" && supportedForms.includes(v),
      ),
  );
  return numberAnswer(numericEntry(answer, item.stem), cfg.forms, cfg.unit).eq(
    numberAnswer(key, supportedForms),
  );
}
export function check(body: any) {
  valid(
    record(body) &&
      Object.keys(body).every((k) =>
        ["answer", "config", "rubric", "stem"].includes(k),
      ),
  );
  for (const value of [body.rubric, body.answer])
    valid(typeof value === "string" && value.length > 0 && value.length <= 180);
  return {
    correct: score(
      {
        itemType: "ShortAnswer",
        config: body.config,
        rubric: body.rubric,
        stem: body.stem,
      },
      body.answer,
    ),
  };
}
function widgets(list: any[] = [], persist = false, stack = true) {
  valid(Array.isArray(list) && list.length <= 8);
  return list.map((w) => {
    const node = renderWidget(w, stack);
    // Strip embedded PNG metadata from stored source as well as rendered output.
    if (persist && node[0] === "png") w.pngBase64 = node[2];
    return node;
  });
}
export function preview(cmd: any) {
  valid(
    record(cmd) &&
      Object.keys(cmd).every((k) => ["widgets", "text", "latex"].includes(k)),
  );
  const body: any[] = cmd.text == null ? [] : renderText(cmd.text);
  if (cmd.latex != null) body.push(latexNode(cmd.latex, true));
  body.push(...widgets(cmd.widgets));
  valid(body.length, "Provide text, latex or widgets.");
  return { body };
}
export function prepare(cmd: any) {
  valid(record(cmd) && record(cmd.config));
  const cfg = cmd.config;
  const stack = isMathSubject(cmd.subject);
  const layout: Record<string, any> = {
    body: [
      ["p", {}, ...renderText(cmd.stem, stack)],
      ...widgets(cmd.widgets, true, stack),
    ],
  };
  for (const group of ["options", "targets"]) {
    if (cfg[group] === undefined) continue;
    valid(record(cfg[group]));
    layout[group] = Object.fromEntries(
      Object.entries(cfg[group]).map(([k, v]) => [
        k,
        renderText(v as string, stack),
      ]),
    );
  }
  valid(
    Buffer.byteLength(JSON.stringify(layout)) <= 1_500_000,
    "Question layout is too large.",
  );
  return layout;
}
