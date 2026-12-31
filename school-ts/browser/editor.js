import { MathfieldElement } from "./mathlive.js";
import { h, math } from "./ui.js";

// Keep the strict school CSP. Translate MathLive's generated measurements
// into CSSOM rules scoped to the field. Never paste HTML or arbitrary CSS.
const layout = new CSSStyleSheet();
const rules = new Map();
const measures =
  /^(?:width|height|(?:min|max)-(?:width|height)|vertical-align|top|left|right|bottom|margin(?:-(?:left|right|top|bottom))?|padding(?:-(?:left|right|top|bottom))?|border-(?:top|bottom|left|right)-width|font-size|line-height|position|display|box-sizing)$/;
const lengths =
  /^(?:-?(?:\d+(?:\.\d*)?|\.\d+)(?:em|ex|px|%|rem)?|auto|relative|absolute|block|inline-block|inline|none|border-box)$/;
MathfieldElement.createHTML = (markup) =>
  markup.replace(/\sstyle=(["'])(.*?)\1/g, (_, quote, raw) => {
    const declarations = [];
    for (const declaration of raw.split(";")) {
      const pair = declaration.split(":");
      if (pair.length !== 2) continue;
      const [name, value] = pair.map((s) => s.trim());
      if (
        measures.test(name) &&
        value.split(/\s+/).every((v) => lengths.test(v))
      )
        declarations.push(name + ":" + value);
    }
    const safe = declarations.join(";");
    if (!safe) return "";
    if (!rules.has(safe)) {
      const id = rules.size;
      if (id >= 3000) return "";
      layout.insertRule('[data-oqmath="' + id + '"]{' + safe + "}", id);
      rules.set(safe, id);
    }
    return ' data-oqmath="' + rules.get(safe) + '"';
  });
MathfieldElement.fontsDirectory = "/tour/";
MathfieldElement.soundsDirectory = null;
MathfieldElement.keypressSound = null;
MathfieldElement.plonkSound = null;
MathfieldElement.speechEngine = "local";

// No simplification. Translate only the notation the existing scorer accepts.
// Always keep groups around both operands of an algebraic fraction.
export function entryValue(latex, config) {
  const algebra = config.input === "algebra";
  let source = latex
    .trim()
    .replaceAll("−", "-")
    .replace(/\\(?:left|right|,|;|!|:|quad| )/g, "")
    .replace(/\s/g, "");
  if (!source) return "";
  // MathLive abbreviates single-token arguments, e.g. \frac34 or \frac{12}5.
  source = source
    .replace(/(\\(?:d|t)?frac)([a-z0-9])/g, "$1{$2}")
    .replace(/(\\(?:d|t)?frac\{(?:[^{}]|\{[^{}]*\})*\})([a-z0-9])/g, "$1{$2}");
  if (!algebra) {
    // Keep the label for the server to verify against the question.
    const label = source.match(/^[a-zA-Z]=/)?.[0] ?? "";
    source = source.slice(label.length);
    const match = /^([+-]?)(\d*)\\(?:d|t)?frac\{(\d+)\}\{(\d+)\}$/.exec(source);
    if (match)
      return (
        label +
        match[1] +
        (match[2] ? match[2] + " " : "") +
        match[3] +
        "/" +
        match[4]
      );
    source = source
      .replace(/\\([%$])/g, "$1")
      .replace(/\{,\}/g, ",")
      .replace(/[−–—]/g, "-");
    return /^[+-]?\$?(?:[\d,]*\.?\d+|\d+\/\d+|\d*[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])(?:[a-zA-Z°]+|%)?$/.test(
      source,
    )
      ? label + source
      : null;
  }
  source = source
    .replace(/\\(?:times|cdot)/g, "*")
    .replace(/\\div/g, "/")
    .replace(/\^\{(\d+)\}/g, "^$1");
  for (let i = 0; i < 12 && source.includes("frac"); i++) {
    const next = source.replace(
      /\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g,
      "(($1)/($2))",
    );
    if (next === source) break;
    source = next;
  }
  return /^[a-zA-Z\d.^*+=/()-]+$/.test(source) && source.length <= 180
    ? source
    : null;
}
const frac = String.raw`\frac{#@}{#?}`;
const fresh = String.raw`\frac{#?}{#?}`;
function seed(raw, algebra) {
  if (!raw) return "";
  const value = raw.trim().replaceAll("−", "-");
  if (!algebra) {
    const label = value.match(/^[a-zA-Z]\s*=\s*/)?.[0] ?? "";
    const scalar = value.slice(label.length);
    const m = /^([-+]?)(?:(\d+) )?(\d+)\/(\d+)$/.exec(scalar);
    if (m)
      return label + m[1] + (m[2] || "") + "\\frac{" + m[3] + "}{" + m[4] + "}";
    return /^[+-]?\d*\.?\d*$/.test(scalar) ? value : null;
  }
  if (!/^[a-z\d.^*+=/() -]+$/.test(value)) return null;
  // Restore the grouped quotient written by entryValue as a fraction.
  let rendered = value.replaceAll("*", "\\cdot ").replace(/\^(\d+)/g, "^{$1}");
  for (let i = 0; i < 12; i++) {
    const next = rendered.replace(
      /\(\(([^()]+)\)\/\(([^()]+)\)\)/g,
      "\\frac{$1}{$2}",
    );
    if (next === rendered) break;
    rendered = next;
  }
  return rendered;
}
export function enhance(form, config, blockPaste) {
  const input = form.querySelector("input[name=number]");
  if (
    !input ||
    !form.isConnected ||
    form.querySelector("fieldset").disabled ||
    input.matches(":focus") ||
    !("adoptedStyleSheets" in document)
  )
    return;
  const algebra = config.input === "algebra",
    forms = config.forms || [],
    mixed = forms.includes("mixed");
  const initial = seed(input.value, algebra);
  if (initial === null) return;
  const plain = input.closest("label");
  const keys = plain.nextElementSibling;
  const hint = keys.nextElementSibling;
  const mf = new MathfieldElement({
    mathVirtualKeyboardPolicy: "manual",
    smartFence: false,
    smartMode: false,
    inlineShortcuts: {},
    smartSuperscript: true,
    defaultMode: "math",
    popoverPolicy: "off",
    mathModeSpace: "",
  });
  mf.setAttribute(
    "aria-label",
    config.unit ? "Your answer in " + config.unit : "Your answer",
  );
  mf.setAttribute("autocomplete", "off");
  mf.setAttribute("inputmode", "none");
  mf.shadowRoot.adoptedStyleSheets = [
    ...mf.shadowRoot.adoptedStyleSheets,
    layout,
  ];
  const alt = h(
    "button",
    { className: "plain", type: "button" },
    "Type instead",
  );
  const panel = h("div", {
    className: "entryPad",
    role: "group",
    "aria-label": "Math keypad",
  });
  const wrapper = h(
    "div",
    "entryEditor",
    h(
      "div",
      "entryTop",
      h("strong", "", math(config.unit || "Your answer")),
      alt,
    ),
    mf,
    panel,
  );
  const problem = form.querySelector(".error");
  const set = (value) => mf.setValue(value, { silenceNotifications: true });
  const inputMode = () => {
    wrapper.hidden = true;
    plain.hidden = keys.hidden = hint.hidden = false;
    input.required = true;
    input.dispatchEvent(new Event("change"));
    input.focus();
  };
  function sync() {
    const value = entryValue(mf.value, config);
    const valid = value != null && value.length <= input.maxLength;
    // A partial entry never goes to the scorer. Keep a draft in the same
    // plain notation when an operand is still missing.
    input.value = valid
      ? value
      : mf
          .getValue("ascii-math")
          .replaceAll("(())", "")
          .slice(0, input.maxLength);
    return valid && value !== "";
  }
  const key = (label, spoken, action, style = "") =>
    h(
      "button",
      {
        type: "button",
        className: "mathKey padKey " + style,
        "aria-label": spoken,
        onpointerdown: (e) => e.preventDefault(),
        onclick: () => {
          if (form.querySelector("fieldset").disabled) return;
          mf.focus({ preventScroll: true });
          // The algebra scorer supports single-digit powers. Step out of
          // the power once its placeholder has actually been filled.
          const exponent = "^{\\placeholder{}}";
          const count = () => mf.value.split(exponent).length;
          const before = algebra && /^[0-9]$/.test(label) ? count() : 0;
          mf.executeCommand(action);
          if (before > 1 && count() < before)
            mf.executeCommand("moveToNextChar");
          changed();
        },
      },
      label,
    );
  const add = (s, name = s, token = s) => key(s, name, ["insert", token]);
  const bar = h("span", "fractionKey", h("span", "", "a"), h("span", "", "b"));
  const nav = [
    key("←", "Move left", "moveToPreviousChar", "padTool"),
    key("→", "Move right", "moveToNextChar", "padTool"),
    key("⌫", "Delete", "deleteBackward", "padTool"),
  ];
  const special = [];
  if (algebra || forms.includes("fraction") || mixed)
    special.push(key(bar, "Fraction", ["insert", frac], "padTool"));
  if (mixed)
    special.push(
      key(
        h(
          "span",
          "mixedKey",
          "1 ",
          h("span", "fractionKey", h("span", "", "a"), h("span", "", "b")),
        ),
        "Mixed number",
        ["insert", fresh],
        "padTool",
      ),
    );
  if (algebra) special.push(key("x²", "Power", ["insert", "^{#?}"], "padTool"));
  const digits = ["7", "8", "9", "4", "5", "6", "1", "2", "3"].map((s) =>
    add(s),
  );
  digits.push(
    add("−", "Minus", "-"),
    add("0"),
    algebra || forms.includes("decimal")
      ? add(".", "Decimal point")
      : key("↶", "Undo", "undo", "padTool"),
  );
  const ops = algebra
    ? [
        add("+", "Plus"),
        add("×", "Multiply", "\\times"),
        add("(", "Open parenthesis"),
        add(")", "Close parenthesis"),
      ]
    : [];
  const actions = [...special, ...nav];
  const extras = algebra
    ? [
        ...(config.variables || []).map((s) => add(s)),
        ...(config.mode === "equation" ? [add("=", "Equals")] : []),
      ]
    : [];
  const grid = h(
    "div",
    "padNumbers" + (algebra ? " withOps" : ""),
    digits.flatMap((k, i) =>
      ops.length && i % 3 === 2 ? [k, ops[(i - 2) / 3]] : [k],
    ),
  );
  panel.append(h("div", "padTools", ...actions), grid);
  if (extras.length) panel.append(h("div", "padTools variables", ...extras));
  // Mount first. The field relies on connected custom-element callbacks.
  plain.before(wrapper);
  try {
    mf.menuItems = [];
    mf.shadowRoot
      .querySelector("[part=keyboard-sink]")
      ?.setAttribute("inputmode", "none");
    set(initial);
    if (initial && entryValue(mf.value, config) === null) {
      wrapper.remove();
      return;
    }
  } catch (e) {
    wrapper.remove();
    throw e;
  }
  plain.hidden = keys.hidden = hint.hidden = true;
  input.required = false;
  function changed() {
    if (wrapper.hidden || !wrapper.isConnected) return;
    const before = input.value;
    sync();
    if (before !== input.value)
      input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  mf.addEventListener("input", (e) => {
    e.stopPropagation();
    queueMicrotask(changed);
  });
  // The default sink may take a frame to activate. Focus it on click
  // so fast hardware keyboard input is delivered to the math field.
  mf.addEventListener(
    "click",
    () => {
      if (!mf.readOnly && document.activeElement !== mf)
        mf.shadowRoot
          .querySelector("[part=keyboard-sink]")
          ?.focus({ preventScroll: true });
    },
    true,
  );
  mf.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        form.requestSubmit();
      }
      if (e.key === "\\") {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  // Only literal, scorer-compatible paste is accepted when the assignment allows it.
  mf.addEventListener(
    "paste",
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (blockPaste) {
        form.dispatchEvent(
          new Event("paste", { bubbles: true, cancelable: true }),
        );
        return;
      }
      const raw = e.clipboardData?.getData("text/plain")?.trim() || "";
      const safe = raw.length <= input.maxLength ? seed(raw, algebra) : null;
      if (safe) mf.insert(safe, { format: "latex" });
    },
    true,
  );
  mf.addEventListener(
    "drop",
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  alt.onclick = () => {
    sync();
    inputMode();
  };
  const visual = h(
    "button",
    {
      type: "button",
      className: "plain",
      onclick: () => {
        const seedText = seed(input.value, algebra);
        if (seedText === null) {
          problem.textContent = "Finish typing this answer before switching.";
          return;
        }
        set(seedText);
        plain.hidden = keys.hidden = hint.hidden = true;
        wrapper.hidden = false;
        input.required = false;
        visual.hidden = true;
        sync();
        mf.focus();
      },
    },
    "Math keypad",
  );
  alt.addEventListener("click", () => {
    visual.hidden = false;
  });
  visual.hidden = true;
  hint.after(visual);
  form.addEventListener(
    "submit",
    (e) => {
      if (!wrapper.hidden && !sync()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        problem.textContent = mf.value
          ? config.input === "algebra"
            ? "Complete the expression or choose Type instead."
            : "Type a number without units. To enter a mixed number, choose Type instead and use a space before the fraction."
          : "Enter your answer.";
        mf.focus();
      }
    },
    true,
  );
  const lock = () => {
    mf.readOnly = form.querySelector("fieldset").disabled;
  };
  new MutationObserver(lock).observe(form.querySelector("fieldset"), {
    attributes: true,
    attributeFilter: ["disabled"],
  });
}
