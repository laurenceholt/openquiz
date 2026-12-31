// Local verification only. From school-ts, run node --import tsx src/math/parity.ts.
// Requires the repository's Python test environment. Add --bank to check the
// operator's private pack in memory. No calls to a school or hosted service.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { PNG } from "pngjs";
import { score, prepare, renderWidget, renderText } from "./index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cases = spawnSync(
  process.env.OQ_PYTHON || root + ".venv/bin/python",
  ["-", ...process.argv.slice(2)],
  {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    input: String.raw`
import sys, json, gzip, random
from tests import student_math_smoke as smoke
from openquizme.math_render import render_widget, render_text
from openquizme.authoring import render, Question
from openquizme.scoring import score

rng = random.Random(423)


def check(kind, q, fn):
    try:
        expected = fn()
    except (ValueError, ZeroDivisionError):
        expected = "invalid"
    print(json.dumps([kind, q, expected]))


def question(stem, widget, rubric, config=smoke.NUMBER, kind="ShortAnswer"):
    return dict(
        stem=stem,
        widgets=[widget],
        rubric=rubric,
        config=config,
        itemType=kind,
        subject="Mathematics",
    )


smoke.question = question
for q in smoke.fixtures():
    check("prepare", q, lambda: render(Question(**q)))
for raw in [
    r"\(1/2+3/4\)",
    r"\(\overline{AB}^2 \approx \sqrt{1.00}\)",
    r"\(\delta+\pi\times 2\)",
    r"\$3 x $2$",
    r"1/3 and 0.14 and 1/12.",
    r"\(x = \dfrac{4}{3}\)",
    r"\(\vec{a} \in \{ x \}\)",
    r"foo \(x^{-5}\) baz",
    r"\(\lim\)",
    r"$x_1^2$",
]:
    check("renderText", raw, lambda: render_text(raw))
for ans in ["1,200", "1200.0", "$1200", "1200 cm", "½", "1½", "1-1/2", "50%", "–4", "- 4", "2X+6","2x+X", "1,20"]:
    for unit in ["","$","cm","%"]:
        cfg={"forms":["integer","fraction","mixed"],"unit":unit}
        key="1200"
        if "X" in ans:
            cfg={"input":"algebra","variables":["x"],"mode":"expression"}
            key="2x+6"
        check("score", {"itemType":"ShortAnswer","config":cfg,"rubric":key,"answer":ans},lambda:score("ShortAnswer",cfg,key,ans))
for i in range(300):
    q = {
        "kind": "coordinatePlane",
        "lines": [{"slope": rng.randint(-8, 8), "intercept": rng.randint(-9, 9)}],
        "points": [{"x": rng.randint(-5, 5), "y": rng.randint(-5, 5), "label": "P"}],
    }
    check("plane", q, lambda: render_widget(q))
    a, b, c, d = [rng.randint(-10, 10) for _ in range(4)]
    cfg = {"input": "algebra", "mode": "equation", "variables": ["x"]}
    key = f"({a}x+{b})({c}x+{d})=0"
    ans = f"{a * c}x^2+{a * d + b * c}x+{b * d + (i % 2)}=0"
    check(
        "algebra",
        {"itemType": "ShortAnswer", "rubric": key, "answer": ans, "config": cfg},
        lambda: score("ShortAnswer", cfg, key, ans),
    )
for i in range(2, 25):
    for q in [
        {
            "kind": "numberLine",
            "maximum": 1,
            "step": f"1/{i}",
            "labelEvery": 2,
            "points": [{"value": f"1/{i}", "label": "P"}],
        },
        {"kind": "fractionModel", "parts": i, "wholes": 2, "shape": "circle", "shaded": i + 1},
        {"kind": "areaModel", "rows": i, "columns": 5, "shaded": i + 1},
        {"kind": "histogram", "minimum": 0, "binWidth": f"1/{i}", "counts": [6, 8, 5]},
    ]:
        check(q["kind"], q, lambda: render_widget(q))
for key,answer,opts in [
 (["Paris","City of Paris"],"  city  OF Paris ",{}),
 (["It’s here"],"it's here",{}),
 (["café"],"Cafe",{}),
 (["café"],"Cafe",{"exactAccents":False}),
 (["one"],"  ",{}),
]:
    cfg={"input":"text", **opts}
    check("score", {"itemType":"ShortAnswer","config":cfg,"rubric":key,"answer":answer},
          lambda:score("ShortAnswer",cfg,key,answer))
if "--bank" in sys.argv:
    for v in json.load(gzip.open("private-bank/variants.json.gz"))["catalog_item"]:
        check(
            "score",
            {"itemType": v["item_type"], "config": v["config"], "rubric": v["rubric"]},
            lambda: score(v["item_type"], v["config"], v["rubric"], v["rubric"]),
        )
`,
  },
);
if (cases.status !== 0) throw cases.error || new Error(cases.stderr);
const counts: Record<string, number> = {};
let errors = 0;
for (const line of cases.stdout.trim().split("\n")) {
  const [kind, input, expected] = JSON.parse(line);
  counts[kind] = (counts[kind] || 0) + 1;
  let actual: any;
  try {
    if (kind === "score" || kind === "algebra")
      actual = score(input, input.answer ?? input.rubric);
    else if (kind === "prepare") actual = prepare(input);
    else if (kind === "renderText") actual = renderText(input);
    else actual = renderWidget(input);
  } catch (err: any) {
    actual = err.status === 422 ? "invalid" : String(err);
  }
  if (kind === "prepare" && input.widgets[0].kind === "image") {
    for (const object of [actual, expected])
      object.body[1][2] = PNG.sync.read(
        Buffer.from(object.body[1][2], "base64"),
      ).data;
  }
  if (!isDeepStrictEqual(actual, expected)) {
    errors++;
    if (errors <= 10)
      console.error("Mismatch for", kind, "sample", counts[kind]);
  }
}
console.log(counts, { errors });
process.exitCode = errors ? 1 : 0;
