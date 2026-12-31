// Port of tests/test_math.py and tests/test_scoring.py. No database or model required.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  score,
  preview,
  prepare,
  check,
  renderText,
  renderWidget,
  latexNode,
} from "./index.ts";
const expressionCases = [
  ["(2x+y)^2", "4x²+4xy+y^2", true],
  ["(x-y)(x+y)", "x^2-y^2", true],
  ["x/3+x/6", "0.5*x", true],
  ["-x^2", "(-x)^2", false],
  ["2(x+1)", "2x+2", true],
  ["(x^2-1)", "(x+1)^2", false],
  ["0.1+0.2", "0.3", true],
  ["x/3", "0.3333x", false],
  ["x**2", "x^{2}", true],
  ["3·x−1", "3x-1", true],
  ["0", "x-x", true],
] as const;
const equationCases = [
  ["3x + 1 = 10", "x=3", true],
  ["x/2=5", "20=2x", true],
  ["x²=2", "(x^2-2)^3=0", true],
  ["x^2=9", "x=3", false],
  ["(x-1)^2=0", "x=1", true],
  ["1=0", "x²=-1", true],
  ["x^4+x^2+1=0", "x^2+1=0", true],
  ["(x^2+1)(x-3)=0", "x=3", true],
  ["(x^2-1)(x-3)=0", "x=3", false],
  ["x=x", "x-x=0", true],
  ["x=x", "x=x+1", false],
  ["0=0", "1=0", false],
  ["x^2=2", "x^2=3", false],
  ["x^8=1", "(x-1)(x+1)=0", true],
] as const;
const invalidExpressions = [
  "1/(x-1)",
  "x/x",
  "1/0",
  "z+1",
  "x^9",
  "2^-2",
  "2.5.1",
  "1 2",
  "x=",
  "1=x",
  "x^2^2",
  "sin(x)",
  "x.attr",
  "lambda x: 1",
  "1e300",
  "x^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8^8",
  "((((((((((((((((((x))))))))))))))))))",
  "((x+1)^4)^4",
  "1234567890123456789",
  "9999999999999^8",
  "0^0",
  "x^",
  " ",
  3,
] as const;
const invalidLatex = [
  "\\href{a}{b}",
  "\\input{x}",
  "\\frac{2}",
  "\\sqrt[3{x}",
  "\\left(3",
  "x^2^3",
  "{}",
  "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{1}}}}}}}}}}}}}}}}}}}",
] as const;
const invalidWidgets = [
  { kind: "numberLine", step: "1/0" },
  { kind: "numberLine", step: 0.001 },
  { kind: "numberLine", points: [{ value: 11 }] },
  { kind: "coordinatePlane", points: [{ x: 3, y: 12 }] },
  { kind: "coordinatePlane", lines: [{ slope: 1, intercept: 20 }] },
  { kind: "coordinatePlane", lines: [{ x: 6 }] },
  { kind: "coordinatePlane", lines: [{ x: 2, slope: 3, intercept: 0 }] },
  { kind: "table", headers: ["A", "B"], rows: [[1]] },
  { kind: "areaModel", rows: 2, columns: 3, shaded: 7 },
  { kind: "dotPlot", minimum: 0, counts: [-1, 2] },
  { kind: "histogram", minimum: 0, binWidth: 0, counts: [1, 2] },
  { kind: "histogram", minimum: 0, binWidth: 5, counts: [-1, 2] },
  { kind: "fractionModel", shape: "circle", parts: 3, wholes: 2, shaded: 7 },
  { kind: "barChart", step: "1/4", values: [3], labels: ["A"] },
  { kind: "barChart", labels: ["A"], values: [9], maximum: 5 },
  { kind: "barChart", labels: ["A"], values: [1], onclick: "x" },
] as const;

const reject = (f: () => unknown) => assert.throws(f, { status: 422 });
const number = (config: any, rubric: string, answer: unknown) =>
  score({ itemType: "ShortAnswer", config, rubric }, answer);
const expression = {
  input: "algebra",
  mode: "expression",
  variables: ["x", "y"],
};
const equation = { input: "algebra", mode: "equation", variables: ["x"] };
for (const [key, answer, expected] of expressionCases)
  test("expression " + key + " vs " + answer, () =>
    assert.equal(number(expression, key, answer), expected),
  );
for (const [key, answer, expected] of equationCases)
  test("equation " + key + " vs " + answer, () =>
    assert.equal(number(equation, key, answer), expected),
  );
test("all 351 real-root pairs of 27 polynomial products", () => {
  const examples: { raw: string; roots: number }[] = [];
  for (let p = 0; p < 3; p++)
    for (let m = 0; m < 3; m++)
      for (let q = 0; q < 3; q++)
        examples.push({
          raw: `(x-2)^${p}(x+4)^${m}(x^2+1)^${q}=0`,
          roots: (p ? 1 : 0) + (m ? 2 : 0),
        });
  for (const [i, a] of examples.entries())
    for (const b of examples.slice(i + 1))
      assert.equal(number(equation, a.raw, b.raw), a.roots === b.roots);
});
invalidExpressions.forEach((answer, i) =>
  test("invalid expression " + i, () =>
    reject(() => number(expression, "x", answer)),
  ),
);
test("equation mode and declared variables required", () => {
  for (const bad of ["x", "x==2", "x=y", "x=1=2", "x=1/(x+1)"])
    reject(() => number(equation, "x=2", bad));
  reject(() => number({ ...equation, variables: ["x", "y"] }, "x=y", "x=y"));
});
test("exact numeric comparison cannot silently round integers", () => {
  const cfg = { forms: ["integer", "fraction", "mixed", "decimal"], unit: "" };
  assert.equal(number(cfg, "9007199254740992", "9007199254740993"), false);
  assert.equal(number(cfg, "-2.5", "−2 1/2"), true);
  reject(() => number(cfg, "0", "1/0"));
});
const bank = JSON.parse(
  readFileSync(new URL("../../../examples/bank.json", import.meta.url), "utf8"),
);
function testResponse(item: any, answer: unknown, expected: string) {
  test(
    "answer " + item.itemType + " " + JSON.stringify(answer) + " " + expected,
    () => {
      if (["invalid", "Incomplete"].includes(expected))
        reject(() => score(item, answer));
      else assert.equal(score(item, answer), expected === "Correct");
    },
  );
}
for (const item of bank)
  for (const [answer, expected] of item.tests)
    testResponse(item, answer, expected);
const exact = { ...bank[1], config: { ...bank[1].config, min: 2, max: 2 } };
testResponse(exact, ["b", "a"], "Correct");
testResponse(exact, ["a"], "Incomplete");
testResponse(exact, ["a", "b", "d"], "invalid");
testResponse(exact, ["a", "c"], "Incorrect");
test("matching without reuse", () => {
  reject(() =>
    score(
      {
        ...bank[3],
        config: { ...bank[3].config, reuse: false },
        rubric: { x: "a", y: "b", z: "c" },
      },
      { x: "a", y: "b", z: "a" },
    ),
  );
});
const count = (node: unknown, tag: string) =>
  JSON.stringify(node).split('"' + tag + '"').length - 1;
test("stacked fractions, operators, currency and literal text", () => {
  const out = renderText(
    "Cost $2 and $4. Compute \\(\\frac{3}{4}x^2+\\sqrt[3]{8}\\) and 1/2.",
  );
  assert.equal(
    out.filter((v) => typeof v === "string").join(""),
    "Cost $2 and $4. Compute  and .",
  );
  assert.equal(count(out, "mfrac"), 2);
  assert.ok(count(out, "msup") && count(out, "mroot"));
  assert.ok(count(renderText("$x_1^2$"), "msubsup"));
  for (const raw of ["\\[\\sqrt{5}\\]", "$$x+1$$"])
    assert.deepEqual(renderText(raw)[0][1], { display: "block" });
  assert.deepEqual(renderText("A <b>literal</b>"), ["A <b>literal</b>"]);
  assert.ok(
    count(latexNode("\\left(2\\pi r\\right) \\text{ inches}"), "mtext"),
  );
  assert.equal(count(renderText("\\(1/2+3/4\\)"), "mfrac"), 2);
  assert.equal(count(renderText("\\(1/2/3+1/2^2\\)"), "mfrac"), 0);
  assert.equal(count(renderText("Use 2/3.5 for the slope."), "mfrac"), 0);
  assert.equal(renderText("It costs $5–$7.").join(""), "It costs $5–$7.");
});
invalidLatex.forEach((raw, i) =>
  test("invalid latex " + i, () => reject(() => latexNode(raw))),
);
invalidWidgets.forEach((w, i) =>
  test("invalid widget " + i, () => reject(() => renderWidget(w))),
);
function svg(w: Record<string, any>) {
  const [tag, attrs, source] = renderWidget(w);
  assert.equal(tag, "img");
  assert.ok(attrs.alt);
  const shapes = (kind: string) =>
    Array.from(
      (source as string).matchAll(
        new RegExp("<" + kind + " ([^>]+)>([^<]*)", "g"),
      ),
      (m) => {
        const attrs: Record<string, string> = Object.fromEntries(
          Array.from(m[1].matchAll(/([\w:-]+)="([^"]*)"/g), (n) => [
            n[1],
            n[2],
          ]),
        );
        attrs.content = m[2];
        return attrs;
      },
    );
  return shapes;
}
test("dot on a full tick, with a stacked fraction", () => {
  const el = svg({
    kind: "numberLine",
    minimum: 0,
    maximum: 1,
    step: "1/4",
    points: [{ value: "1/4", label: "P" }],
  });
  const point = el("circle")[0],
    x = point.cx,
    tick = el("line").find((t) => t.x1 === x && t.x2 === x)!;
  assert.ok(+tick.y2 - Number(tick.y1) > 2 * Number(point.r));
  assert.deepEqual(
    el("text")
      .filter((t) => t.x === x)
      .map((t) => t.content),
    ["1", "4", "P"],
  );
});
test("line extends to both boundaries with continuation arrows", () => {
  const el = svg({
    kind: "coordinatePlane",
    lines: [{ slope: 1, intercept: 1 }],
  });
  const lines = (width: number) =>
    el("line").filter((n) => n["stroke-width"] === String(width));
  const line = lines(2.3)[0],
    grid = lines(1)[0],
    arrows = lines(1.9);
  assert.equal(line.x1, grid.x1);
  assert.equal(line.y2, grid.y1);
  assert.equal(arrows.length, 12);
  for (const suffix of ["1", "2"])
    assert.equal(
      arrows.filter(
        (a) => a.x1 === line["x" + suffix] && a.y1 === line["y" + suffix],
      ).length,
      2,
    );
});
test("vertical line avoids overprinted tick labels", () => {
  const el = svg({ kind: "coordinatePlane", lines: [{ x: 2, dashed: true }] });
  const line = el("line").find((l) => l["stroke-width"] === "2.3")!;
  assert.ok(line.x1 === line.x2 && line["stroke-dasharray"]);
  assert.equal(el("text").filter((t) => t.content === "2").length, 2);
  assert.ok(el("text").every((t) => t.x !== line.x1));
});
test("table, area model, dot plots and safe chart labels", () => {
  const table = renderWidget({
    kind: "table",
    headers: ["A", "B"],
    rows: [[1, "\\(\\frac{4}{5}\\)"]],
    rowHeaders: true,
  });
  assert.equal(count(table, "mfrac"), 1);
  assert.equal(count(table, "scope"), 3);
  assert.equal(
    svg({ kind: "areaModel", rows: 2, columns: 4, shaded: 3 })("rect").length,
    8,
  );
  assert.equal(
    svg({ kind: "dotPlot", minimum: 0, counts: [0, 2, 1] })("circle").length,
    3,
  );
  const bars = svg({
    kind: "barChart",
    labels: ["<x>", "Dogs"],
    values: [1, 2],
  });
  assert.equal(bars("rect").length, 2);
  assert.equal(bars("x").length, 0);
  assert.ok(bars("text").some((t) => t.content === "&lt;x&gt;"));
});
for (const [shape, element] of [
  ["strip", "rect"],
  ["circle", "path"],
])
  test("multiple wholes " + shape, () => {
    const shapes = svg({
      kind: "fractionModel",
      shape,
      parts: 4,
      wholes: 2,
      shaded: 5,
    })(element);
    assert.deepEqual(
      shapes.map((r) => r.fill !== "white"),
      [true, true, true, true, true, false, false, false],
    );
  });
test("box plot whiskers and quartiles align with the scale", () => {
  const w = {
      kind: "boxPlot",
      minimum: 0,
      maximum: 10,
      low: 1,
      q1: 2,
      median: 4,
      q3: 7,
      high: 9,
    },
    el = svg(w);
  const box = el("rect")[0],
    median = el("line").find((n) => n["stroke-width"] === "2.5")!,
    ticks = el("text").filter((t) => /^\d+$/.test(t.content));
  assert.equal(ticks[2].x, box.x);
  assert.equal(ticks[4].x, median.x1);
  assert.equal(+ticks[7].x, Number(box.x) + Number(box.width));
  for (const bad of [{ median: 8 }, { high: 11 }, { q1: "1.001" }])
    reject(() => renderWidget({ ...w, ...bad }));
});
test("histogram bins meet and fractional labels stack", () => {
  const figure = svg({
      kind: "histogram",
      minimum: 0,
      binWidth: "1/4",
      counts: [2, 4, 1, 3],
    }),
    bars = figure("rect");
  assert.equal(bars.length, 4);
  assert.equal(+bars[0].height * 2, +bars[1].height);
  assert.equal(+bars[0].x + Number(bars[0].width), +bars[1].x);
  assert.ok(figure("text").every((t) => !t.content.includes("/")));
  const vertical = svg({
    kind: "barChart",
    step: "1/4",
    values: ["1/2"],
    labels: ["A"],
  });
  assert.ok(vertical("text").every((t) => !t.content.includes("/")));
});
test("teacher preview, check, and layout contain identical math", () => {
  const widget = {
    kind: "coordinatePlane",
    lines: [{ slope: 3, intercept: -9 }],
  };
  const layout = prepare({
    stem: "Write an equation with the same solutions as \\(3x=9\\).",
    config: equation,
    widgets: [widget],
  });
  const seen = preview({
    text: "Evaluate",
    latex: "\\frac{3}{4}",
    widgets: [widget],
  });
  assert.equal(count(seen, "mfrac"), 1);
  assert.equal(count(layout, "math"), 1);
  assert.deepEqual(layout.body[1], seen.body.at(-1));
  assert.deepEqual(
    check({ config: equation, rubric: "2x+1=7", answer: "x=3" }),
    { correct: true },
  );
  reject(() => check({ config: equation, rubric: "2x+1=7", answer: "2/x=1" }));
  reject(() => preview({ latex: "\\input{bad}" }));
});
