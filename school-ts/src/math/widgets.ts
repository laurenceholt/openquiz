/** Static question stimuli. Only the fixed SVG vocabulary below reaches the player. */
import { Rational as R, checkInput as valid, zero } from "./exact.ts";
import { renderText } from "./latex.ts";
import { pngNode } from "./png.ts";

const ink = "#202832",
  grid = "#bdc5cb",
  shade = "#b1c4d1";
type Input = Record<string, any>;
type Node = any[];
type XY = [number, number];
type Segment = [XY, XY];
type Rect = [number, number, number, number];

function keys(o: Input, fields: string) {
  const allowed = fields.split(" ");
  valid(
    o &&
      typeof o === "object" &&
      !Array.isArray(o) &&
      Object.keys(o).every((k) => allowed.includes(k)),
    "Unexpected widget parameter.",
  );
}
function list(v: unknown, min: number, max: number): any[] {
  valid(Array.isArray(v) && v.length >= min && v.length <= max);
  return v;
}
function int(v: unknown, min: number, max: number): number {
  valid(typeof v === "number" && Number.isInteger(v) && v >= min && v <= max);
  return v;
}
function flag(v: unknown, fallback = false): boolean {
  if (v === undefined) return fallback;
  valid(typeof v === "boolean");
  return v;
}
function label(value: unknown, limit = 12) {
  valid(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= limit &&
      !/[\x00-\x1f]/.test(value),
  );
  return value;
}
function n(raw: unknown): R {
  if (raw instanceof R) {
    valid(Math.abs(+raw) <= 100000 && (!raw.n || Math.abs(+raw) >= 0.00001));
    return raw;
  }
  valid(
    typeof raw === "number"
      ? Number.isFinite(raw) &&
          Math.abs(raw) <= 100000 &&
          (!raw || Math.abs(raw) >= 0.00001)
      : typeof raw === "string" &&
          raw.length <= 16 &&
          /^-?\d{1,6}(?:\/\d{1,5}|\.\d{1,6})?$/.test(raw),
    "Use a valid number or fraction.",
  );
  return n(R.parse(String(raw)));
}
function ticks(a: unknown, b: unknown, c: unknown, limit: number) {
  const start = n(a),
    end = n(b),
    step = n(c);
  valid(
    +step > 0 && +end > +start,
    "Use an increasing axis and positive step.",
  );
  const count = end.sub(start).div(step);
  valid(
    count.d === 1n && +count <= limit,
    `Use at most ${limit} equal steps ending exactly at the maximum.`,
  );
  return Array.from({ length: +count + 1 }, (_, i) => start.add(step.scale(i)));
}
function name(v: R, fractions = false) {
  let value = v.toString();
  if (v.d !== 1n && !fractions) {
    const decimal = String(Number((+v).toFixed(6)));
    if (!decimal.includes("e") && R.parse(decimal).eq(v)) value = decimal;
  }
  valid(value.length <= 8, "Use shorter scale labels.");
  return value.replace("-", "−");
}
function safe(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}
// SVG fixtures and archived layouts use ties-to-even rounding. At two decimal
// places an exact binary midpoint must be an odd multiple of 1/8.
function f(v: number) {
  if (Number.isInteger(v * 8) && Math.abs(v * 8) % 2 === 1) {
    const lower = Math.floor(v * 100);
    return ((lower + Math.abs(lower % 2)) / 100).toFixed(2);
  }
  return v.toFixed(2);
}
class SVG {
  readonly width: number;
  readonly height: number;
  elements: string[] = [];
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  line(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    weight = 1.5,
    color = ink,
    dashed = false,
  ) {
    const dash = dashed ? ' stroke-dasharray="6 4"' : "";
    this.elements.push(
      `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${color}" stroke-width="${weight}"${dash}/>`,
    );
  }
  text(
    x: number,
    y: number,
    text: string,
    size = 15,
    anchor = "middle",
    italic = false,
  ) {
    const style = italic
      ? ' font-family="Georgia, serif" font-style="italic"'
      : "";
    this.elements.push(
      `<text x="${f(x)}" y="${f(y)}" text-anchor="${anchor}" font-size="${size}" fill="${ink}"${style}>${safe(text)}</text>`,
    );
  }
  mark(x: number, y: number, open = false) {
    this.elements.push(
      `<circle cx="${f(x)}" cy="${f(y)}" r="4" stroke="${ink}" stroke-width="1.6" fill="${open ? "white" : ink}"/>`,
    );
  }
  arrow(x: number, y: number, dx: number, dy: number) {
    const angle = Math.atan2(dy, dx);
    for (const offset of [-0.45, 0.45])
      this.line(
        x,
        y,
        x - 8 * Math.cos(angle + offset),
        y - 8 * Math.sin(angle + offset),
        1.9,
      );
  }
  rect(x: number, y: number, w: number, h: number, filled = false) {
    this.elements.push(
      `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="${filled ? shade : "white"}" stroke="${ink}" stroke-width="1.4"/>`,
    );
  }
  tick(x: number, y: number, text: string) {
    if (!text.includes("/")) {
      this.text(x, y + 5, text);
      return;
    }
    let [top, bottom] = text.split("/");
    if (top.startsWith("−")) {
      top = top.slice(1);
      this.text(x - 4 * Math.max(top.length, bottom.length) - 4, y + 5, "−");
      x += 6;
    }
    const half = 4 * Math.max(top.length, bottom.length) + 1;
    this.text(x, y - 4, top, 13);
    this.line(x - half, y, x + half, y, 1.25);
    this.text(x, y + 14, bottom, 13);
  }
  node(alt: string): Node {
    const src = `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${this.height}" viewBox="0 0 ${this.width} ${this.height}" font-family="Arial, sans-serif">${this.elements.join("")}</svg>`;
    return ["img", { alt, width: this.width }, src];
  }
}
function table(w: Input, stack: boolean): Node {
  keys(w, "kind headers rows caption rowHeaders");
  const headers = list(w.headers, 1, 10),
    rows = list(w.rows, 1, 20),
    rowHeaders = flag(w.rowHeaders);
  const cell = (v: unknown, scope?: string) => {
    valid(
      typeof v === "string"
        ? v.length <= 160
        : typeof v === "number" && Number.isFinite(v),
    );
    return [
      scope ? "th" : "td",
      scope ? { scope } : {},
      ...renderText(String(v), stack),
    ];
  };
  const out: Node = ["table", {}];
  if (w.caption != null) {
    valid(typeof w.caption === "string" && w.caption.length <= 120);
    if (w.caption) out.push(["caption", {}, ...renderText(w.caption, stack)]);
  }
  out.push(["thead", {}, ["tr", {}, ...headers.map((t) => cell(t, "col"))]]);
  out.push([
    "tbody",
    {},
    ...rows.map((r) => [
      "tr",
      {},
      ...list(r, headers.length, headers.length).map((v, i) =>
        cell(v, rowHeaders && i === 0 ? "row" : undefined),
      ),
    ]),
  ]);
  return ["div", { scroll: true }, out];
}
function numberLine(w: Input): Node {
  keys(
    w,
    "kind alt minimum maximum step labelEvery points arrows fractions hideLabels",
  );
  const {
    minimum = 0,
    maximum = 10,
    step = 1,
    arrows = true,
    labelEvery = 1,
    points = [],
    hideLabels = [],
  } = w;
  const scale = ticks(minimum, maximum, step, 24);
  const asFractions = flag(w.fractions) || String(step).includes("/");
  const every = int(labelEvery, 1, 24);
  const hidden = new Set(list(hideLabels, 0, 25).map((v) => n(v).toString()));
  const marks = new Map<string, { open: boolean; label: string }>();
  const values = scale.map((v) => v.toString());
  for (const v of hidden) valid(values.includes(v));
  for (const m of list(points, 0, 10)) {
    keys(m, "value open label");
    const key = n(m.value).toString();
    valid(
      !marks.has(key) && values.includes(key),
      "Points must use distinct, existing tick positions.",
    );
    marks.set(key, {
      open: flag(m.open),
      label: m.label == null ? "" : label(m.label),
    });
  }
  const labels = scale.map((v, i) =>
    i % every === 0 && !hidden.has(values[i]) ? name(v, asFractions) : "",
  );
  const markWidth = Math.max(
    0,
    ...[...marks.values()].map((m) => m.label.length * 10),
  );
  const widest = Math.max(markWidth, 35, ...labels.map((s) => s.length * 9)),
    margin = Math.max(40, Math.floor(widest / 2) + 6);
  const space = Math.max(18, Math.ceil((widest + 8) / every), markWidth + 8);
  const width = Math.max(410, margin * 2 + (scale.length - 1) * space);
  valid(
    width <= 810,
    "The scale is too dense. Use shorter point labels or increase labelEvery.",
  );
  const svg = new SVG(width, 112),
    y = 46,
    dx = (width - 2 * margin) / (scale.length - 1);
  svg.line(12, y, width - 12, y, 1.8);
  if (flag(arrows)) {
    svg.arrow(12, y, -1, 0);
    svg.arrow(width - 12, y, 1, 0);
  }
  const descriptions = values.map((v, i) => {
    const x = margin + i * dx;
    svg.line(x, y - 9, x, y + 9, 1.7);
    if (labels[i]) svg.tick(x, 81, labels[i]);
    let description = labels[i] || "unlabeled";
    const mark = marks.get(v);
    if (mark) {
      svg.mark(x, y, mark.open);
      if (mark.label) svg.text(x, 22, mark.label, 16);
      description += ` with ${mark.open ? "open" : "filled"} point ${mark.label}`;
    }
    return description;
  });
  return svg.node(
    w.alt ||
      "Number line. Equally spaced ticks from left to right: " +
        descriptions.join(", "),
  );
}

// Clip the infinite mathematical line to the window before drawing arrows.
function clip(
  line: Input,
  xlo: number,
  xhi: number,
  ylo: number,
  yhi: number,
): [[R, R], [R, R]] {
  if (Object.hasOwn(line, "x")) {
    keys(line, "x dashed");
    const x = n(line.x);
    valid(xlo <= +x && +x <= xhi);
    return [
      [x, n(ylo)],
      [x, n(yhi)],
    ];
  }
  keys(line, "slope intercept dashed");
  const m = n(line.slope),
    b = n(line.intercept);
  let left = n(xlo),
    right = n(xhi);
  if (m.n) {
    const [a, z] = [n(ylo).sub(b).div(m), n(yhi).sub(b).div(m)].sort(
      (u, v) => +u - +v,
    );
    if (+a > +left) left = a;
    if (+z < +right) right = z;
  } else valid(ylo <= +b && +b <= yhi);
  valid(+left < +right, "The line must cross the plot.");
  return [
    [left, m.mul(left).add(b)],
    [right, m.mul(right).add(b)],
  ];
}
function plane(w: Input): Node {
  keys(w, "kind alt xMin xMax yMin yMax step lines points connect close");
  const {
    xMin = -5,
    xMax = 5,
    yMin = -5,
    yMax = 5,
    step = 1,
    lines = [],
    points = [],
    connect = false,
    close = false,
  } = w;
  int(xMin, -99, 0);
  int(xMax, 1, 99);
  int(yMin, -99, 0);
  int(yMax, 1, 99);
  int(step, 1, 50);
  list(points, 0, 20);
  list(lines, 0, 4);
  const xs = ticks(xMin, xMax, step, 16),
    ys = ticks(yMin, yMax, step, 16);
  valid(
    xs.some((t) => !t.n) &&
      ys.some((t) => !t.n) &&
      Math.min(xs.length, ys.length) >= 3,
    "Each axis needs two intervals and a tick at zero.",
  );
  valid(
    (!flag(connect) || points.length >= 2) &&
      (!flag(close) || (connect && points.length >= 3)),
  );
  const cell = Math.min(
    65,
    Math.max(32, Math.floor(420 / Math.max(xs.length - 1, ys.length - 1))),
  );
  const x0 = 52,
    y0 = 42,
    x1 = x0 + cell * (xs.length - 1),
    y1 = y0 + cell * (ys.length - 1);
  const svg = new SVG(x1 + 44, y1 + 44);
  const xy = (x: R, y: R): XY => [
    x0 + ((+x - xMin) * cell) / step,
    y1 - ((+y - yMin) * cell) / step,
  ];
  const [ox, oy] = xy(zero, zero);
  for (const t of xs) {
    const x = xy(t, zero)[0];
    svg.line(x, y0, x, y1, 1, grid);
  }
  for (const t of ys) {
    const y = xy(zero, t)[1];
    svg.line(x0, y, x1, y, 1, grid);
  }
  svg.line(x0 - 14, oy, x1 + 14, oy, 1.7);
  svg.line(ox, y0 - 14, ox, y1 + 14, 1.7);
  svg.arrow(x0 - 14, oy, -1, 0);
  svg.arrow(x1 + 14, oy, 1, 0);
  svg.arrow(ox, y0 - 14, 0, -1);
  svg.arrow(ox, y1 + 14, 0, 1);
  svg.text(x1 + 26, oy + 5, "x", 17, "middle", true);
  svg.text(ox + 2, y0 - 24, "y", 17, "middle", true);
  const occupied: Rect[] = [
    [x1 + 18, oy - 10, x1 + 38, oy + 10],
    [ox - 8, 1, ox + 9, 27],
  ];
  const segments: Segment[] = [
    [
      [x0 - 14, oy],
      [x1 + 14, oy],
    ],
    [
      [ox, y0 - 14],
      [ox, y1 + 14],
    ],
  ];
  for (const t of xs)
    if (t.n) {
      const x = xy(t, zero)[0];
      svg.line(x, oy - 3, x, oy + 3, 1.2);
    }
  for (const t of ys)
    if (t.n) {
      const y = xy(zero, t)[1];
      svg.line(ox - 3, y, ox + 3, y, 1.2);
    }
  const desc = [
    `Coordinate plane. x from ${xMin} to ${xMax}, y from ${yMin} to ${yMax}, step ${step}.`,
  ];
  for (const line of lines) {
    valid(line && typeof line === "object");
    const [a, b] = clip(line, xMin, xMax, yMin, yMax),
      [x, y] = xy(...a),
      [u, v] = xy(...b);
    valid(
      Math.hypot(x - u, y - v) >= 24,
      "Too little of the line is visible to show its arrows.",
    );
    segments.push([
      [x, y],
      [u, v],
    ]);
    svg.line(x, y, u, v, 2.3, "#101820", flag(line.dashed));
    svg.arrow(x, y, x - u, y - v);
    svg.arrow(u, v, u - x, v - y);
    desc.push(
      `${line.dashed ? "Dashed" : "Solid"} line extends through (${a[0]}, ${a[1]}) and (${b[0]}, ${b[1]}).`,
    );
  }
  const coords: XY[] = [];
  for (const pt of points) {
    keys(pt, "x y label open");
    const a = n(pt.x),
      b = n(pt.y);
    valid(
      +a >= xMin && +a <= xMax && +b >= yMin && +b <= yMax,
      "Point outside the coordinate plane.",
    );
    if (pt.label != null) label(pt.label, 4);
    coords.push(xy(a, b));
    desc.push(
      `${flag(pt.open) ? "Open" : "Filled"} point ${pt.label || ""} at (${a}, ${b}).`,
    );
  }
  if (connect) {
    for (let i = 0; i < coords.length - (close ? 0 : 1); i++) {
      const a = coords[i],
        b = coords[(i + 1) % coords.length];
      segments.push([a, b]);
      svg.line(...a, ...b, 2);
    }
    desc.push("Connected in order" + (close ? " as a closed polygon." : "."));
  }
  for (const [x, y] of coords) occupied.push([x - 5, y - 5, x + 5, y + 5]);
  // Shift tick labels away from axes and lines. Omit an unreadable tick label
  // but reject a diagram that cannot accommodate an authored point label.
  function place(positions: XY[], text: string, size = 13) {
    const half = text.length * (size === 15 ? 5 : 4),
      h = Math.floor(size / 2) + 2;
    for (const [u, v] of positions) {
      const rect: Rect = [u - half - 1, v - h, u + half + 1, v + h],
        [l, t, r, b] = rect;
      if (l < 2 || r > svg.width - 2 || t < 2 || b > svg.height - 2) continue;
      if (occupied.some(([x, y, X, Y]) => l < X && x < r && t < Y && y < b))
        continue;
      if (
        segments.some(
          ([[x, y], [X, Y]]) =>
            Math.min(x, X) < r &&
            Math.max(x, X) > l &&
            Math.min(y, Y) < b &&
            Math.max(y, Y) > t &&
            Math.abs((u - x) * (Y - y) - (v - y) * (X - x)) <=
              (half + 2) * Math.abs(Y - y) + (h + 1) * Math.abs(X - x),
        )
      )
        continue;
      svg.text(u, v + Math.floor(size / 3), text, size);
      occupied.push(rect);
      return true;
    }
    return false;
  }
  place(
    [13, -13].flatMap((dy) => [-11, 11].map((dx): XY => [ox + dx, oy + dy])),
    "0",
  );
  for (const t of xs)
    if (t.n) {
      const x = xy(t, zero)[0],
        s = name(t),
        shift = Math.min(cell / 3, s.length * 4 + 4);
      place(
        [0, shift, -shift].flatMap((dx) =>
          [14, -14].map((dy): XY => [x + dx, oy + dy]),
        ),
        s,
      );
    }
  for (const t of ys)
    if (t.n) {
      const y = xy(zero, t)[1],
        s = name(t),
        shift = s.length * 4 + 6;
      place(
        [0, -11, 11].flatMap((dy) =>
          [-shift, shift].map((dx): XY => [ox + dx, y + dy]),
        ),
        s,
      );
    }
  coords.forEach(([x, y], i) => {
    const p = points[i];
    svg.mark(x, y, p.open);
    if (p.label) {
      const space = p.label.length * 5 + 9;
      const anchors = [
        [1, -1],
        [-1, -1],
        [1, 1],
        [-1, 1],
        [0, -1],
        [0, 1],
        [1, 0],
        [-1, 0],
      ];
      valid(
        place(
          anchors.map(([dx, dy]) => [x + dx * space, y + dy * 17]),
          p.label,
          15,
        ),
        "Point labels overlap. Use a shorter label or less crowded plot.",
      );
    }
  });
  return svg.node(w.alt || desc.join(" "));
}

function bars(w: Input): Node {
  const histogram = w.kind === "histogram";
  keys(
    w,
    histogram
      ? "kind alt minimum binWidth counts step maximum xLabel yLabel title"
      : "kind alt labels values step maximum yLabel title",
  );
  const {
    step = 1,
    yLabel = histogram ? "Frequency" : null,
    xLabel,
    title,
    maximum,
  } = w;
  const inc = n(step);
  let vals: R[], labels: string[];
  if (histogram) {
    int(step, 1, 100000);
    if (maximum != null) int(maximum, 1, 100000);
    vals = list(w.counts, 2, 12).map((v) => n(int(v, 0, 100000)));
    const start = n(w.minimum),
      span = n(w.binWidth);
    labels = ticks(start, start.add(span.scale(vals.length)), span, 12).map(
      (t) => name(t, String(w.binWidth).includes("/")),
    );
  } else {
    vals = list(w.values, 1, 9).map(n);
    labels = list(w.labels, vals.length, vals.length).map((v) => label(v));
    valid(
      labels.length === new Set(labels).size,
      "Use one unique label per bar.",
    );
  }
  valid(vals.every((v) => v.n >= 0n) && inc.n > 0n);
  const top = Math.max(...vals.map((v) => +v));
  const high =
    maximum == null
      ? inc.scale(Math.max(1, ...vals.map((v) => Math.ceil(+v.div(inc)))))
      : n(maximum);
  const scale = ticks(0, high, inc, 12);
  valid(top <= +high, "Bar value exceeds the vertical scale.");
  const gap = Math.max(48, ...labels.map((t) => t.length * 10 + 12)),
    right = histogram ? Math.floor(gap / 2) : 15;
  const width = Math.max(420, 88 + right + vals.length * gap);
  valid(width <= 820, "Use shorter labels for this chart.");
  const svg = new SVG(width, histogram && xLabel ? 373 : 343);
  const x0 = 88,
    x1 = width - right,
    y0 = 50,
    y1 = 287;
  const desc = [
    `${title || (histogram ? "Histogram" : "Bar chart")}. Vertical axis ${yLabel || ""} from 0 to ${high} in steps of ${inc}.`,
  ];
  if (title != null) {
    label(title, 42);
    valid(title.length * 10 <= width - 12);
    svg.text(width / 2, 23, title, 17);
  }
  if (yLabel != null)
    svg.elements.push(
      `<text transform="translate(18 170) rotate(-90)" text-anchor="middle" fill="${ink}" font-size="15">${safe(label(yLabel, 20))}</text>`,
    );
  for (const t of scale) {
    const y = y1 - (y1 - y0) * +t.div(high);
    svg.line(x0, y, x1, y, 1, grid);
    const text = name(t, String(step).includes("/"));
    valid(text.length <= 6);
    if (text.includes("/")) {
      valid(
        scale.length <= 8,
        "Use at most seven intervals for a fractional vertical scale.",
      );
      svg.tick(x0 - 28, y, text);
    } else svg.text(x0 - 8, y + 5, text, 14, "end");
  }
  const dx = (x1 - x0) / vals.length;
  if (histogram) {
    if (xLabel != null) {
      svg.text(width / 2, y1 + 68, label(xLabel, 36));
      desc.push(`Horizontal axis: ${xLabel}.`);
    }
    labels.forEach((t, i) => {
      const x = x0 + i * dx;
      svg.line(x, y1, x, y1 + 5);
      svg.tick(x, y1 + 26, t);
    });
  }
  vals.forEach((value, i) => {
    const x = x0 + (i + 0.5) * dx,
      height = (y1 - y0) * +value.div(high);
    const barWidth = histogram ? dx : dx * 0.56;
    if (height) {
      valid(height >= 2, "The vertical scale hides the smallest value.");
      svg.rect(x - barWidth / 2, y1 - height, barWidth, height, true);
    }
    if (!histogram) svg.text(x, y1 + 22, labels[i], 14);
    desc.push(
      labels[i] +
        (histogram ? " to " + labels[i + 1] : "") +
        ": " +
        value.toString() +
        ".",
    );
  });
  svg.line(x0, y0, x0, y1);
  svg.line(x0, y1, x1, y1);
  return svg.node(w.alt || desc.join(" "));
}

function area(w: Input): Node {
  keys(w, "kind alt rows columns shaded");
  const rows = int(w.rows, 1, 12),
    cols = int(w.columns, 1, 12),
    shaded = int(w.shaded, 0, rows * cols);
  const cell = Math.min(62, Math.floor(460 / cols), Math.floor(350 / rows));
  const svg = new SVG(cols * cell + 16, rows * cell + 16);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      svg.rect(8 + c * cell, 8 + r * cell, cell, cell, r * cols + c < shaded);
  return svg.node(
    w.alt ||
      `A grid with ${rows} rows and ${cols} columns, ${shaded} cells shaded.`,
  );
}
function fractions(w: Input): Node {
  keys(w, "kind alt shape parts wholes shaded");
  const { wholes = 1, parts, shape, shaded } = w;
  int(parts, 2, 12);
  int(wholes, 1, 4);
  int(shaded, 0, wholes * parts);
  valid(shape === "strip" || shape === "circle");
  const circle = shape === "circle",
    cols = wholes < 4 ? wholes : 2;
  const svg = circle
    ? new SVG(cols * 146, Math.ceil(wholes / cols) * 146)
    : new SVG(380, wholes * 66);
  for (let whole = 0; whole < wholes; whole++) {
    const x = 73 + (whole % cols) * 146,
      y = 73 + Math.floor(whole / cols) * 146;
    for (let i = 0; i < parts; i++) {
      const filled = i + whole * parts < shaded;
      if (!circle) {
        svg.rect(
          10 + i * (360 / parts),
          10 + whole * 66,
          360 / parts,
          46,
          filled,
        );
        continue;
      }
      const point = (j: number) => {
        const a = (j * 2 * Math.PI) / parts;
        return (
          (x + 62 * Math.sin(a)).toFixed(3) +
          " " +
          (y - 62 * Math.cos(a)).toFixed(3)
        );
      };
      svg.elements.push(
        `<path d="M ${x} ${y} L ${point(i)} A 62 62 0 0 1 ${point(i + 1)} Z" fill="${filled ? shade : "white"}" stroke="${ink}" stroke-width="1.5"/>`,
      );
    }
  }
  return svg.node(
    w.alt ||
      `${wholes} ${shape}${wholes !== 1 ? "s" : ""}, each divided into ${parts} equal parts. ${shaded} parts shaded in total.`,
  );
}

function axis(w: Input, scale: R[], y: number) {
  const names = scale.map((t) => name(t, String(w.step).includes("/")));
  const spacing = Math.max(35, ...names.map((s) => s.length * 9 + 6));
  const width = Math.max(400, 94 + (scale.length - 1) * spacing);
  valid(width <= 820, "Use shorter plot labels.");
  const svg = new SVG(width, y + 82),
    unit = (width - 94) / (scale.length - 1);
  svg.line(17, y, width - 17, y);
  names.forEach((t, i) => {
    const x = 47 + i * unit;
    svg.line(x, y - 5, x, y + 5);
    svg.tick(x, y + 26, t);
  });
  if (w.label != null) svg.text(width / 2, y + 65, label(w.label, 36));
  return { svg, unit };
}
function dots(w: Input): Node {
  keys(w, "kind alt minimum step counts label");
  const { step = 1 } = w,
    start = n(w.minimum),
    inc = n(step);
  const counts = list(w.counts, 2, 16).map((v) => int(v, 0, 15));
  const scale = ticks(start, start.add(inc.scale(counts.length - 1)), inc, 15);
  const y = 30 + Math.max(...counts) * 14;
  const { svg, unit } = axis(w, scale, y);
  const desc = counts.map((count, i) => {
    for (let j = 0; j < count; j++) svg.mark(47 + i * unit, y - 14 - 14 * j);
    return `${scale[i]}: ${count} dots`;
  });
  return svg.node(w.alt || (w.label || "Dot plot") + ". " + desc.join(", "));
}
function box(w: Input): Node {
  keys(w, "kind alt minimum maximum step low q1 median q3 high label");
  const { step = 1 } = w,
    scale = ticks(w.minimum, w.maximum, step, 20);
  const data = [w.low, w.q1, w.median, w.q3, w.high].map(n);
  valid(
    +data[0] >= +scale[0] &&
      +data[4] <= +scale.at(-1)! &&
      data.every((v, i) => !i || +v >= +data[i - 1]),
    "Use an ordered five-number summary within the plot range.",
  );
  const { svg, unit } = axis(w, scale, 104);
  const xs = data.map((v) => 47 + +v.sub(scale[0]).div(n(step)) * unit);
  valid(
    xs.every((v, i) => !i || v === xs[i - 1] || v - xs[i - 1] >= 5),
    "Summary values are too close to distinguish.",
  );
  const [lo, q1, median, q3, hi] = xs;
  svg.line(lo, 49, q1, 49, 1.7);
  svg.line(q3, 49, hi, 49, 1.7);
  for (const x of [lo, hi]) svg.line(x, 34, x, 64, 1.7);
  if (q3 > q1) svg.rect(q1, 22, q3 - q1, 54, true);
  svg.line(median, 22, median, 76, 2.5);
  return svg.node(
    w.alt ||
      `${w.label || "Box plot"}. Whiskers at ${data[0]} and ${data[4]}. Box from ${data[1]} to ${data[3]}, with a line at ${data[2]}.`,
  );
}

export function renderWidget(w: Input, stack = true): Node {
  valid(w && typeof w === "object" && !Array.isArray(w));
  if (w.alt != null) label(w.alt, 720);
  switch (w.kind) {
    case "table":
      return table(w, stack);
    case "numberLine":
      return numberLine(w);
    case "coordinatePlane":
      return plane(w);
    case "barChart":
    case "histogram":
      return bars(w);
    case "areaModel":
      return area(w);
    case "fractionModel":
      return fractions(w);
    case "dotPlot":
      return dots(w);
    case "boxPlot":
      return box(w);
    case "image": {
      keys(w, "kind alt width pngBase64");
      const { width = 640 } = w;
      return pngNode(w.pngBase64, label(w.alt, 720), int(width, 1, 820));
    }
    default:
      valid(false, "Unknown representation widget.");
  }
}
