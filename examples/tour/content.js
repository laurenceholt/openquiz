// Decode only the small presentation vocabulary produced by the importer and authoring API.
// MathML stays native, and SVG is an image, never an active document.
import { isMathSubject, latexNode, matchesPreviousText, renderText } from "./latex.js";

const htmlTags = new Set(
  "p ul li div span strong br table caption tbody thead tr td th".split(" "),
);
const mathTags = new Set(
  "math mi mrow mtext mspace mn mo mfrac msqrt mroot msup msub msubsup mover mstyle mpadded".split(
    " ",
  ),
);
const attrs = new Set(
  "rowspan colspan scope width height depth mathvariant stretchy linethickness scriptlevel display displaystyle accent lspace rspace aria-label".split(
    " ",
  ),
);

function scrollTarget(frame, label) {
  if (label) {
    frame.tabIndex = 0;
    frame.setAttribute("role", "region");
    frame.setAttribute("aria-label", label);
  } else {
    frame.removeAttribute("tabindex");
    frame.removeAttribute("role");
    frame.removeAttribute("aria-label");
  }
}

// A long equation must stay legible on a phone and retain its first and last terms.
// Keep native MathML semantics while confining any horizontal scroll to the math.
function equation(math, display) {
  if (display !== "block" && math.textContent.length <= 10) return math;
  const frame = document.createElement("span");
  frame.className = "figureScroll equationScroll";
  frame.style.display = display === "block" ? "block" : "inline-block";
  if (display !== "block") {
    frame.style.verticalAlign = "middle";
    frame.style.margin = "0";
  }
  math.style.maxWidth = "none";
  math.style.width = "max-content";
  if (display === "block") math.style.minWidth = "100%";
  frame.append(math);
  scrollTarget(frame, "Math expression");
  // Inline formulas that fit should occupy exactly the same space as
  // shorter MathML. WebKit reserves an extra gutter inside scroll frames.
  // Measure after layout and recheck on font changes and viewport resizes.
  let container;
  const observer = new ResizeObserver(() => {
    if (!frame.isConnected) {
      observer.disconnect();
      return;
    }
    if (!container) {
      container = frame.parentElement;
      while (container.parentElement && !container.clientWidth)
        container = container.parentElement;
      observer.observe(container);
    }
    const overflow = math.getBoundingClientRect().width > container.clientWidth + 1;
    if (display !== "block")
      frame.style.display = overflow ? "inline-block" : "contents";
    scrollTarget(frame, overflow ? "Math expression" : null);
  });
  observer.observe(math);
  return frame;
}

// The zoom control works in disabled preview fieldsets as well as the player.
function diagram(img) {
  if (img.classList.contains("measure")) return img;
  const box = document.createElement("span");
  box.className = "diagram";
  const viewport = document.createElement("span");
  viewport.className = "diagramViewport";
  viewport.append(img);
  const toggle = document.createElement("span");
  toggle.className = "diagramScale";
  // Very wide plots can exceed the desktop player as well as phones.
  if (Number(img.getAttribute("width")) > 660)
    toggle.style.display = "inline-block";
  toggle.setAttribute("role", "button");
  toggle.setAttribute("aria-pressed", "false");
  toggle.tabIndex = 0;
  toggle.textContent = "Enlarge diagram";
  toggle.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const enlarged = box.classList.toggle("enlarged");
    scrollTarget(
      viewport,
      enlarged ? "Enlarged diagram. Use the arrow keys to pan." : null,
    );
    if (!enlarged) viewport.scrollLeft = 0;
    toggle.setAttribute("aria-pressed", String(enlarged));
    toggle.textContent = enlarged ? "Fit diagram" : "Enlarge diagram";
  };
  toggle.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle.click();
    } else if (
      box.classList.contains("enlarged") &&
      ["ArrowLeft", "ArrowRight"].includes(e.key)
    ) {
      e.preventDefault();
      viewport.scrollLeft += e.key === "ArrowRight" ? 60 : -60;
    }
  };
  // Use a container query so the control also appears in narrow desktop panels.
  box.append(viewport, toggle);
  return box;
}
function childrenOf(nodes, inMath = false, stack = true) {
  const parts = nodes.flatMap((node, i) => {
    if (typeof node !== "string") return build(node, inMath, stack);
    return inMath || !stack ? node : fractionParts(node, nodes[i - 1]);
  });
  return inMath || !stack ? parts : encloseFractions(parts);
}

function build(node, inMath, stack) {
  const [tag, props, ...children] = node;
  if (tag === "img" || tag === "png") {
    const img = document.createElement("img");
    img.alt = props.alt;
    img.src =
      tag === "png"
        ? "data:image/png;base64," + children[0]
        : "data:image/svg+xml;charset=utf-8," + encodeURIComponent(children[0]);
    if (props.width === "print") img.className = "measure";
    else img.width = props.width;
    return diagram(img);
  }
  if (!mathTags.has(tag) && !htmlTags.has(tag))
    throw Error("Unknown question layout");
  const el = mathTags.has(tag)
    ? document.createElementNS("http://www.w3.org/1998/Math/MathML", tag)
    : document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (attrs.has(name)) el.setAttribute(name, value);
    if (name === "scroll") el.className = "figureScroll";
    if (name === "text-align" && ["left", "right", "center"].includes(value))
      el.style.textAlign = value;
    if (name === "background-color" && /^#[0-9a-f]{3,8}$/i.test(value))
      el.style.backgroundColor = value;
    if (name === "font-weight" && value === "bold")
      el.style.fontWeight = "bold";
  }
  el.append(...childrenOf(children, inMath || mathTags.has(tag), stack));
  if ((tag === "mrow" || tag === "math") && el.textContent.match(/[/⁄]/))
    stackOperators(el);
  if (tag === "mtext" && /[/⁄]/.test(el.textContent)) {
    const parts = encloseFractions(fractionParts(el.textContent), false);
    if (parts.some((x) => typeof x !== "string")) {
      const row = document.createElementNS(ns, "mrow");
      for (const p of parts) {
        if (typeof p === "string") {
          const text = document.createElementNS(ns, "mtext");
          text.textContent = p;
          row.append(text);
        } else row.append(p.firstElementChild);
      }
      return row;
    }
  }
  if (props.scroll) {
    const fallback = el.querySelector("table")
      ? "Question table"
      : "Question figure";
    scrollTarget(el, el.querySelector("caption")?.textContent || fallback);
  }
  if (tag === "math") {
    spaceOperators(el);
    return equation(el, props.display);
  }
  return el;
}
// Stored layouts can predate the player. Normalize at display time so the
// same expression works in a question, a choice, and an answer review.
function spaceOperators(math) {
  const tallPairs = [];
  for (const row of [math, ...math.querySelectorAll("mrow")]) {
    let previous;
    const bars = [];
    const fences = [];
    for (const node of row.children) {
      if (node.localName === "mspace") continue;
      const op = node.localName === "mo" ? node.textContent : "";
      const expectsValue = !previous ||
        (previous.localName === "mo" && previous.getAttribute("form") !== "postfix" &&
         ![")", "]", "}", "!", "%", "°"].includes(previous.textContent));
      // An exponent can be attached to the closing bar. Pair only bars
      // around values, leaving a bar between two values as a separator.
      const base = node.matches("msup,msub,msubsup") ? node.firstElementChild : node;
      if (base?.localName === "mo" && base.textContent === "|") {
        if (expectsValue || (!bars.length && (previous?.localName === "mn" ||
            previous?.getAttribute("form") === "postfix"))) bars.push(base);
        else if (bars.length) {
          bars.pop().setAttribute("form", "prefix");
          base.setAttribute("form", "postfix");
        }
      }
      if (["−", "-", "+"].includes(op) && expectsValue) {
        node.setAttribute("form", "prefix");
        node.setAttribute("lspace", "0");
        node.setAttribute("rspace", "0");
      }
      if (op === "(" || op === "[") fences.push({open: node});
      if (fences.length && (node.localName === "mfrac" || node.querySelector("mfrac")))
        for (const pair of fences) pair.tall = node;
      if (op === ")" || op === "]") {
        const pair = fences.pop();
        if (pair?.tall) tallPairs.push({...pair, close: node});
      }
      previous = node;
    }
  }
  // Some system fonts have no stretchable parentheses. Only compensate
  // for the missing height, leaving a native full-height glyph alone.
  if (!tallPairs.length) return;
  new ResizeObserver(() => {
    for (const {open, close, tall} of tallPairs) {
      const target = tall.getBoundingClientRect().height;
      for (const fence of [open, close]) {
        const height = fence.clientHeight;
        fence.style.transform = height && height < target
          ? "scaleY(" + (target + 3) / height + ")" : "";
      }
    }
  }).observe(math);
}

export function renderParts(nodes, stack = true) {
  const fragment = document.createDocumentFragment();
  fragment.append(...childrenOf(nodes, false, stack));
  return fragment;
}

// Passage text is literal (including prices and dates). Only explicit inline
// math opts in. Keep an unsupported expression readable as the original text.
function markedParts(text) {
  const nodes = [];
  let at = 0;
  for (const match of text.matchAll(/\\\(([\s\S]*?)\\\)/g)) {
    try {
      const expression = latexNode(match[1]);
      nodes.push(text.slice(at, match.index), expression);
      at = match.index + match[0].length;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  nodes.push(text.slice(at));
  return nodes;
}
export function passageText(text) {
  return renderParts(markedParts(text), false);
}
export function mathSubject(item) {
  return isMathSubject(item.subject);
}

// Older layouts stacked dates and lost the spacing after commas. Only
// refresh exact matches to the formatter. Keep custom layouts and figures.
export function questionParts(item, text, layout, body = false) {
  const stack = mathSubject(item);
  if (!layout) {
    const raw = String(text ?? "");
    // Unformatted questions and answer explanations can use any of
    // the author's supported delimiters, unlike literal reading passages.
    if (/\$.*\$|\\\[/.test(raw)) {
      try {
        return renderParts(renderText(raw, false), stack);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return renderParts(markedParts(raw), stack);
  }
  const dates = !stack && /\d\/\d/.test(text);
  const thousands = /\d(?:,|\{,\})\d{3}/.test(text);
  if (dates || thousands) {
    const [first, ...rest] = layout;
    const saved = body ? first?.[0] === "p" && first.slice(2) : layout;
    try {
      const stored = JSON.stringify(saved);
      if (
        saved &&
        ((dates && JSON.stringify(renderText(text)) === stored) ||
          (thousands &&
            (matchesPreviousText(text, stack, stored) ||
              (dates && matchesPreviousText(text, true, stored)))))
      ) {
        const parts = renderText(text, stack);
        layout = body ? [["p", first[1], ...parts], ...rest] : parts;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return renderParts(layout, stack);
}

// The same decoder handles imported text fragments, ordinary stems and review.
// Keep complete math nodes intact. In unmarked text the slope in 3/4x is
// (3/4) times x. A compound divisor must be grouped, as in 3/(4x).
const glyphs = new Map(
  Object.entries({
    "¼": "1/4",
    "½": "1/2",
    "¾": "3/4",
    "⅓": "1/3",
    "⅔": "2/3",
    "⅕": "1/5",
    "⅖": "2/5",
    "⅗": "3/5",
    "⅘": "4/5",
    "⅙": "1/6",
    "⅚": "5/6",
    "⅐": "1/7",
    "⅛": "1/8",
    "⅜": "3/8",
    "⅝": "5/8",
    "⅞": "7/8",
    "⅑": "1/9",
    "⅒": "1/10",
  }),
);
const unit = "(?:km|cm|mm|mi|sec|min|hr|kg|m|ft|in|g|s|h|mL|L|N|°[CF])[²³]?";
const number = String.raw`\d{1,64}(?:\.\d{1,32})?`;
const group = String.raw`(?:(?:log|ln|cos|sin|tan)|\d{1,12})?\([^()/\n]{1,96}\)`;
const symbol = "(?:[A-Z]{2}|[A-Za-zπθ])[²³]?";
const atom =
  group +
  "|" +
  number +
  "\\s+" +
  unit +
  "(?![a-z])|" +
  unit +
  "(?![a-z])|√?" +
  symbol;
const rate = new RegExp("^(?:" + number + "\\s*)?" + unit + "\\s*[/⁄]\\s*" + unit + "$");
const fraction = new RegExp(
  "(?<![\\p{L}\\d/])(" +
    atom +
    "|√?" +
    number +
    "(?:" +
    symbol +
    ")?)\\s*[/⁄]\\s*([−+-]?(?:" +
    atom +
    "|√?" +
    number +
    "))(?![\\d/]|[A-Za-z]{2})|[" +
    [...glyphs.keys()].join("") +
    "]",
  "gu",
);
const ns = "http://www.w3.org/1998/Math/MathML";
function part(token) {
  const value =
    token.startsWith("(") && token.endsWith(")") ? token.slice(1, -1) : token;
  const tag = /^[−+-]?\d+(?:,\d{3})*(?:\.\d+)?$/.test(value)
    ? "mn"
    : /^[a-zπθ]$/i.test(value)
      ? "mi"
      : "mtext";
  const el = document.createElementNS(ns, tag);
  el.textContent = value;
  return el;
}
export function stackedText(text) {
  return encloseFractions(fractionParts(text));
}
function fractionParts(text, previous) {
  const raw = String(text);
  const nodes = [];
  let at = 0;
  for (const match of raw.matchAll(fraction)) {
    // Currency symbols may be their own node in stored layouts.
    const prefix = match.index ? raw[match.index - 1] : previous;
    if (rate.test(match[0]) ||
        (typeof prefix === "string" && /[$£€]$/.test(prefix) &&
         /^(?:s|min|h|hr)$/.test(match[2]))) continue;
    if (match.index > at) nodes.push(raw.slice(at, match.index));
    const [top, bottom] = glyphs.has(match[0])
      ? glyphs.get(match[0]).split("/")
      : [match[1], match[2]];
    const math = document.createElementNS(ns, "math");
    const frac = document.createElementNS(ns, "mfrac");
    math.classList.add("textFraction");
    math.setAttribute("aria-label", top + " over " + bottom);
    frac.append(part(top), part(bottom));
    math.append(frac);
    nodes.push(math);
    at = match.index + match[0].length;
  }
  if (at < raw.length) nodes.push(raw.slice(at));
  return nodes;
}

// Layouts may contain pre-rendered fractions between ordinary text nodes.
// Pair delimiters before touching the DOM. Words or a line break disqualify
// their enclosing group, but an inner mathematical group can still qualify.
function encloseFractions(parts, wrap = true) {
  const isFraction = (el) =>
    el?.localName === "math" &&
    el.childElementCount === 1 &&
    el.firstElementChild.localName === "mfrac";
  if (
    !parts.some(isFraction) ||
    !parts.some((p) => typeof p === "string" && /[([]/.test(p))
  )
    return parts;

  const pieces = parts.flatMap((p) =>
    typeof p === "string" ? p.split(/([()[\]])/).filter(Boolean) : p,
  );
  // Only paired, mathematical ranges become MathML. Everything outside them,
  // including unmatched delimiters and prose, stays in the original text.
  const stack = [],
    pairs = new Map();
  for (const [i, piece] of pieces.entries()) {
    const group = stack.at(-1);
    if (piece === "(" || piece === "[") {
      stack.push({
        start: i,
        close: piece === "(" ? ")" : "]",
        valid: true,
        fraction: false,
      });
    } else if (group) {
      if (piece === ")" || piece === "]") {
        stack.pop();
        group.valid &&= group.close === piece;
        if (group.valid) pairs.set(group.start, group.fraction);
        const parent = stack.at(-1);
        if (parent) {
          parent.valid &&= group.valid;
          parent.fraction ||= group.fraction;
        }
      } else if (isFraction(piece)) {
        group.fraction = true;
      } else if (
        typeof piece !== "string" ||
        /[^\d., \tA-Za-zπθ²³√+\-−×·÷=<>≤≥≠%]/.test(piece) ||
        /[A-Za-z]\./.test(piece) ||
        // A two-letter product next to an operator (xy + ...) is math.
        // Keep prose, including short words before a fraction, as text.
        /[A-Za-z]{2}/.test(
          piece.replace(
            /\b[A-Za-z]{2}(?=\s*[+\-−×·÷=<>≤≥≠])|[+\-−×·÷=<>≤≥≠]\s*[A-Za-z]{2}\b/g,
            "",
          ),
        )
      ) {
        group.valid = false;
      }
    }
  }
  if (!pairs.size) return parts;

  const result = [];
  let math, row;
  for (const [i, piece] of pieces.entries()) {
    // Give nested pairs their own row so only their own contents set the height.
    if (pairs.get(i) || (row && pairs.has(i))) {
      if (!math) {
        math = document.createElementNS(ns, "math");
        math.classList.add("textFraction");
      }
      const inner = document.createElementNS(ns, "mrow");
      (row || math).append(inner);
      row = inner;
    }
    if (!row) {
      result.push(piece);
    } else if (isFraction(piece)) {
      row.append(piece.firstElementChild);
    } else {
      const tokens = piece.match(/√?\d+(?:,\d{3})*(?:\.\d+)?|[ \t]+|./gu);
      for (const [index, token] of tokens.entries()) {
        if (/^√\d/.test(token)) {
          const root = document.createElementNS(ns, "msqrt");
          root.append(part(token.slice(1)));
          row.append(root);
        } else if (/^\d/.test(token)) row.append(part(token));
        else if (/^[A-Za-zπθ]$/.test(token)) {
          const letter = part(token);
          letter.setAttribute("mathvariant", "normal");
          row.append(letter);
          math.classList.add("proseMath");
        } else if (/^\s/.test(token)) {
          // A mixed number needs a space. MathML operators supply their own.
          if (
            index === tokens.length - 1 &&
            row.lastElementChild?.localName === "mn" &&
            isFraction(pieces[i + 1])
          )
            row.append(part(" "));
        } else {
          const op = document.createElementNS(ns, "mo");
          if (token === "√") op.setAttribute("stretchy", "false");
          op.textContent = token;
          row.append(op);
        }
      }
      if (piece === ")" || piece === "]") {
        row = row.parentElement;
        if (row === math) {
          spaceOperators(math);
          result.push(wrap ? equation(math) : math);
          math = row = null;
        }
      }
    }
  }
  return result;
}

// Some authored LaTeX arrives as sibling MathML tokens (mi, mo "/", mi).
// Fold the adjacent operands without disturbing existing mfrac nodes or
// turning the division sign in a division exercise into a fraction.
function stackOperators(row) {
  const op = (el) => (el?.localName === "mo" ? el.textContent : null);
  const at = (el, forward) =>
    forward ? el?.nextElementSibling : el?.previousElementSibling;
  const operand = (el, forward) => {
    if (!el) return [];
    if (forward && ["-", "−", "+"].includes(op(el))) {
      const following = el.nextElementSibling;
      if (!following || op(following) !== null) return [];
      return [el, following];
    }
    const first = forward ? "(" : ")",
      end = forward ? ")" : "(";
    if (op(el) !== first) return op(el) === null ? [el] : [];
    const parts = [];
    let depth = 0;
    for (let node = el; node; node = at(node, forward)) {
      parts.push(node);
      if (op(node) === first) depth++;
      if (op(node) === end && --depth === 0)
        return forward ? parts : parts.reverse();
    }
    return [];
  };
  const group = (parts) => {
    if (parts.length === 1) return parts[0];
    const el = document.createElementNS(ns, "mrow");
    el.append(...parts);
    return el;
  };
  for (const bar of [...row.children]) {
    if (!["/", "⁄"].includes(op(bar)) || bar.parentNode !== row) continue;
    const top = operand(bar.previousElementSibling, false),
      bottom = operand(bar.nextElementSibling, true);
    if (!top.length || !bottom.length) continue;
    const result = document.createElementNS(ns, "mfrac");
    result.append(group(top), group(bottom));
    bar.replaceWith(result);
  }
}
