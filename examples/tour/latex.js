// Shared with the school API. Return only the supported native layout nodes.
// The API supplies its own validator so invalid input keeps the usual 422 errors.
// Subject labels are free text. Older math-bank items omit the subject.
const mathematics =
  /(?:^|[^\p{L}])(?:maths?|mathematics|(?:pre[- _]?)?algebra|geometry|statistics|stats|(?:pre[- _]?)?calc(?:ulus)?|trig(?:onometry)?|arithmetic|probability|numeracy|fractions|decimals|number[- _]+sense|quantitative[- _]+reasoning)(?!\p{L})/iu;
export function isMathSubject(subject) {
  return !subject || mathematics.test(subject.trim());
}

function validate(condition, detail) {
  if (!condition) throw new SyntaxError(detail || "Invalid math");
}

const greek = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  rho: "ρ",
  sigma: "σ",
  tau: "τ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Delta: "Δ",
  Sigma: "Σ",
  Omega: "Ω",
};
const symbols = {
  times: "×",
  cdot: "·",
  div: "÷",
  pm: "±",
  mp: "∓",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  approx: "≈",
  sim: "∼",
  equiv: "≡",
  cong: "≅",
  infty: "∞",
  circ: "°",
  degree: "°",
  angle: "∠",
  triangle: "△",
  perp: "⊥",
  parallel: "∥",
  to: "→",
  rightarrow: "→",
  leftrightarrow: "↔",
  in: "∈",
  notin: "∉",
  cup: "∪",
  cap: "∩",
  ldots: "…",
  cdots: "⋯",
  "%": "%",
  $: "$",
  "{": "{",
  "}": "}",
  "|": "‖",
  colon: ":",
};
const space = {
  ",": "0.17em",
  ";": "0.28em",
  ":": "0.22em",
  " ": "0.33em",
  quad: "1em",
  qquad: "2em",
};
const closers = {
  "\\(": "\\)",
  "\\[": "\\]",
  $: "$",
  $$: "$$",
};
const operators = new Set([
  "!",
  "%",
  "'",
  "(",
  ")",
  "*",
  "+",
  ",",
  "-",
  ".",
  "/",
  ":",
  "<",
  "=",
  ">",
  "?",
  "[",
  "]",
  "|",
  "°",
  "±",
  "·",
  "×",
  "÷",
  "′",
  "″",
  "→",
  "−",
  "∞",
  "∠",
  "≈",
  "≠",
  "≤",
  "≥",
  "△",
]);
const functions = new Set([
  "arccos",
  "arcsin",
  "arctan",
  "cos",
  "cot",
  "csc",
  "ln",
  "log",
  "max",
  "min",
  "sec",
  "sin",
  "tan",
]);

// The renderer creates inert MathML nodes for the player's allowlist.
// Avoid arbitrary TeX expansion and keep answer matching independent.
// Group thousands while the original spacing and delimiters are known.
// Once converted to MathML, "1,250" and "1, 250" could otherwise sound
// identical. Inside coordinates a bare comma separates the two numbers.
const numeral = /^(?:\d+(?:\.\d+)?|\.\d+)/;
const groupedNumeral = /^\d{1,3}(?:(?:,|\{,\})\d{3})+(?:\.\d+)?(?!\d)/;
function numberAt(source, index, afterOperator = true) {
  const tail = source.slice(index);
  const grouped = groupedNumeral.exec(tail)?.[0];
  if (grouped) {
    const before = source.slice(0, index).trimEnd();
    const after = tail.slice(grouped.length).trimStart();
    if (
      grouped.includes("{,}") ||
      /,0/.test(grouped) ||
      // A leading sign in (-3,120) is unary. The comma still divides a point.
      (afterOperator &&
        /(?:[×÷*=]|\\(?:cdot|times|div)|[^\s([,]\s*[+−-])$/.test(before)) ||
      /^[×÷+−*=-]|^\\(?:cdot|times|div)\b/.test(after) ||
      (!/[([,]$|\\\{$/.test(before) && !/^[)\],]|^\\\}/.test(after))
    )
      return grouped;
  }
  return numeral.exec(tail)?.[0];
}

function stack(nodes) {
  const out = [];
  const edge = (n) => !n || (n[0] === "mo" && n[2] !== "/" && n[2] !== "÷");
  for (let i = 0; i < nodes.length; i++) {
    if (
      nodes[i][0] === "mn" &&
      nodes[i + 2]?.[0] === "mn" &&
      nodes[i + 1][0] === "mo" &&
      nodes[i + 1][2] === "/" &&
      edge(nodes[i - 1]) &&
      edge(nodes[i + 3])
    ) {
      out.push(["mfrac", {}, nodes[i], nodes[i + 2]]);
      i += 2;
    } else out.push(nodes[i]);
  }
  return out;
}
// Match the three automatic formats in older saves. Do not change an
// imported or custom layout just because its question text contains commas.
const priorNumbers = [
  (source, index) => numeral.exec(source.slice(index))?.[0],
  (source, index) => numberAt(source, index, false),
  (source, index) => {
    const tail = source.slice(index);
    return (
      /^\d{1,3}(?:,\d{3})+(?:\.\d+)?(?=\s*(?:[×÷+−*=-]|\\(?:cdot|times|div)\b))/.exec(
        tail,
      )?.[0] ?? numeral.exec(tail)?.[0]
    );
  },
];
export function matchesPreviousText(text, stack, saved) {
  return priorNumbers.some(
    (readNumber) =>
      JSON.stringify(renderText(text, stack, validate, readNumber)) === saved,
  );
}

export function latexNode(
  raw,
  display = false,
  requireMath = validate,
  readNumber = numberAt,
) {
  requireMath(
    typeof raw === "string" &&
      raw.trim() &&
      raw.length <= 512 &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(raw),
  );
  let at = 0,
    depth = 0;
  function peek() {
    while (at < raw.length && /\s/.test(raw[at])) at++;
    return raw[at] ?? "";
  }
  function take() {
    const c = peek();
    requireMath(c);
    at++;
    return c;
  }
  function row(stop = "") {
    const nodes = [];
    let left = 0;
    while (peek() !== stop) {
      requireMath(peek());
      if (
        raw.startsWith("\\left", at) &&
        !raw.startsWith("\\leftrightarrow", at)
      ) {
        at += 5;
        requireMath(["(", "[", "|", "\\"].includes(peek()));
        left++;
      } else if (
        raw.startsWith("\\right", at) &&
        !raw.startsWith("\\rightarrow", at)
      ) {
        at += 6;
        requireMath(left && [")", "]", "|", "\\"].includes(peek()));
        left--;
      }
      let base = atom();
      const scripts = {};
      while (peek() === "^" || peek() === "_") {
        const op = take();
        requireMath(!scripts[op]);
        scripts[op] = atom(true);
      }
      if (scripts._ && scripts["^"])
        base = ["msubsup", {}, base, scripts._, scripts["^"]];
      else if (scripts._ || scripts["^"])
        base = [
          scripts._ ? "msub" : "msup",
          {},
          base,
          scripts._ || scripts["^"],
        ];
      nodes.push(base);
    }
    requireMath(left === 0 && nodes.length);
    if (stop) at++;
    const children = stack(nodes);
    return children.length === 1 ? children[0] : ["mrow", {}, ...children];
  }
  function atom(single = false) {
    requireMath(++depth <= 16);
    try {
      const c = take();
      if (c === "{") return row("}");
      if (c === "\\") return command();
      const number = !single && readNumber(raw, at - 1);
      if (number) {
        at += number.length - 1;
        return ["mn", {}, number.replaceAll("{,}", ",")];
      }
      if (/\d/.test(c)) return ["mn", {}, c];
      if (/\p{L}/u.test(c)) return ["mi", {}, c];
      requireMath(
        operators.has(c),
        "Unsupported math character or missing argument.",
      );
      return ["mo", {}, c === "-" ? "−" : c === "*" ? "×" : c];
    } finally {
      depth--;
    }
  }
  function command() {
    const key = /^[A-Za-z]+|^./.exec(raw.slice(at))?.[0];
    requireMath(key);
    at += key.length;
    if (Object.hasOwn(greek, key)) return ["mi", {}, greek[key]];
    if (Object.hasOwn(symbols, key)) return ["mo", {}, symbols[key]];
    if (Object.hasOwn(space, key)) return ["mspace", { width: space[key] }];
    if (functions.has(key)) return ["mi", { mathvariant: "normal" }, key];
    if (["frac", "dfrac", "tfrac"].includes(key)) {
      const f = ["mfrac", {}, atom(true), atom(true)];
      return key === "frac"
        ? f
        : ["mstyle", { displaystyle: String(key === "dfrac") }, f];
    }
    if (key === "sqrt") {
      if (peek() === "[") {
        at++;
        const index = row("]");
        return ["mroot", {}, atom(true), index];
      }
      return ["msqrt", {}, atom(true)];
    }
    if (["overline", "bar", "vec", "widehat", "hat"].includes(key)) {
      const accent = key === "vec" ? "→" : key.endsWith("hat") ? "^" : "¯";
      return ["mover", { accent: "true" }, atom(true), ["mo", {}, accent]];
    }
    requireMath(
      ["text", "mathrm", "operatorname"].includes(key),
      "Unsupported LaTeX command. Use the documented math subset.",
    );
    peek();
    const text = /^\{([^{}\\]{1,120})\}/.exec(raw.slice(at));
    requireMath(text);
    at += text[0].length;
    return ["mtext", {}, text[1]];
  }
  return ["math", display ? { display: "block" } : {}, row()];
}
export function renderText(
  text,
  stackFractions = true,
  requireMath = validate,
  readNumber = numberAt,
) {
  requireMath(
    typeof text === "string" &&
      text.trim() &&
      text.length <= 8192 &&
      !text.includes("\0"),
    "Use 1–8192 characters per text block.",
  );
  const result = [];
  function prose(source) {
    if (!stackFractions) {
      if (source) result.push(source);
      return;
    }
    let i = 0;
    for (const m of source.matchAll(
      /(?<![\p{L}\p{N}_./])(\d{1,9})\/(\d{1,9})(?![\p{L}\p{N}_/]|\.\d)/gu,
    )) {
      if (m.index > i) result.push(source.slice(i, m.index));
      result.push([
        "math",
        {},
        ["mfrac", {}, ["mn", {}, m[1]], ["mn", {}, m[2]]],
      ]);
      i = m.index + m[0].length;
    }
    if (i < source.length) result.push(source.slice(i));
  }
  const open = /\\\(|\\\[|\\\$|\$\$|\$/g;
  let pos = 0,
    match;
  while ((match = open.exec(text))) {
    prose(text.slice(pos, match.index));
    const mark = match[0],
      start = open.lastIndex;
    if (mark === "\\$") {
      result.push("$");
      pos = start;
      continue;
    }
    const closing = closers[mark],
      end = text.indexOf(closing, start);
    if (
      mark === "$" &&
      (end < 0 ||
        /\s/.test(text[start]) ||
        /\s/.test(text[end - 1]) ||
        (/\d/.test(text[start]) && /\d/.test(text[end + 1])))
    ) {
      result.push("$");
      pos = start;
      continue;
    }
    requireMath(end >= 0, "Unclosed LaTeX delimiter.");
    result.push(
      latexNode(
        text.slice(start, end),
        mark === "$$" || mark === "\\[",
        requireMath,
        readNumber,
      ),
    );
    pos = end + closing.length;
    open.lastIndex = pos;
  }
  prose(text.slice(pos));
  return result;
}
