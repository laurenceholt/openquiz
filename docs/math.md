# Deterministic math tools

Teachers and approved classroom agents can use these tools without starting an assignment. Student submissions use the same deterministic scorer on the server. No model, network call, script execution or third-party math runtime is involved.

## Preview a question

`POST /api/v1/math/preview` accepts any combination of text, one display equation and up to eight widgets. It returns a `Layout` containing the same restricted MathML, table and inert SVG image nodes used in the student player.

```json
{
  "text": "What value of \\(x\\) makes this equation true?",
  "latex": "\\frac{3}{4}x+2=11",
  "widgets": [
    {"kind":"numberLine","minimum":0,"maximum":16,"step":2}
  ]
}
```

In an authored question, use `stem` and `widgets`. The stem, option labels, matching targets and table cells can contain LaTeX. Keep the original source with the immutable revision. Updating a widget rendering does not automatically change the presentation of an existing revision.

- Prefer `\( ... \)` inline and `\[ ... \]` for display. Double each backslash in JSON. Dollar delimiters also work. Use `\$` for unambiguous currency in a sentence that includes math.
- Plain integer fractions such as 3/4 render vertically. The math subset includes arithmetic, braced groups, powers, subscripts, fractions, square and indexed roots, accents, common Greek letters, elementary functions, comparisons and short text labels.
- Use braces around multi-character arguments, such as `x^{10}`. The display grammar limits each expression to 512 characters and 16 nested levels. Unknown commands, file references, markup commands and macros are rejected. This is a display grammar, so an expression rendered successfully may still be outside the scoring grammar.

## Widget examples

Choose up to eight of the following examples for a single preview. The same format works in question creation. The OpenAPI schema lists fields, limits and defaults.

```json
[
  {"kind":"table","headers":["Hours","Miles"],"rows":[[1,6],[2,12]],"rowHeaders":true},
  {"kind":"numberLine","minimum":0,"maximum":1,"step":"1/4","points":[{"value":"1/4","label":"P"}]},
  {"kind":"coordinatePlane","lines":[{"slope":1,"intercept":1}],"points":[{"x":2,"y":3,"label":"A"}]},
  {"kind":"barChart","labels":["Cats","Dogs"],"values":[6,8],"maximum":10,"step":2},
  {"kind":"histogram","minimum":0,"binWidth":20,"counts":[2,6,8,4,1],"xLabel":"Minutes"},
  {"kind":"areaModel","rows":2,"columns":4,"shaded":3},
  {"kind":"fractionModel","shape":"circle","parts":4,"wholes":2,"shaded":5},
  {"kind":"dotPlot","minimum":0,"counts":[1,2,4,3,0],"label":"Books read"},
  {"kind":"boxPlot","minimum":0,"maximum":10,"low":1,"q1":3,"median":4,"q3":7,"high":10}
]
```

- Use a fraction string for exact tick positions. Points stay centered on full-length ticks. Omit selected labels with `hideLabels`. The generated description respects hidden labels.
- Coordinate planes use the same scale on both axes. Each axis must include zero and have 2–16 intervals. A line extends to both window edges with arrowheads. Use `{"x":2,"dashed":true}` for a vertical dashed line. To draw segments or polygons, set `connect` to true and optionally `close` to true on the plane and supply ordered points. Numeric labels move or disappear if a crossing line would obscure them.
- Fraction models divide each of up to four identical wholes into 2–12 equal parts. Use `circle` or `strip` for the shape. The shaded count spans all wholes. An area model divides one rectangle into rows and columns of equal squares.
- Histogram counts apply to consecutive equal-width bins starting at `minimum`. Set `step` and `maximum` for the frequency axis. Box plots take the five-number summary directly. The whiskers end at `low` and `high`, and the axis runs from `minimum` to `maximum`. Specify any quartile convention when deriving these values from raw data.
- Each graphic supports an optional `alt` description. Check the default description before publishing. When reading a graph is the skill under assessment, write an accessible equivalent that preserves the task. The renderer checks geometry and placement limits. It cannot determine pedagogical suitability.
- Tables include headers and a scrollable viewport. All graphics are static stimuli. The player captures answers with its ordinary response controls.

### Embedded images

For a picture that cannot be drawn by the other widgets, send an `image` widget. Supply a meaningful text alternative and the raw standard Base64 string for a PNG. URLs, HTML, SVG uploads, animations and data URL prefixes are rejected. For example, an agent running Python can build the widget from an authorized local file.

```python
from base64 import b64encode
from pathlib import Path

widget = {
    "kind": "image",
    "alt": "Three rows of four circles, with two circles crossed out.",
    "pngBase64": b64encode(Path("circles.png").read_bytes()).decode("ascii"),
    "width": 360,
}
```

The optional `width` limits the default display width in CSS pixels. Its default is 640 and its maximum is 820. Use a static PNG with up to 8 bits per channel, 1,600 pixels per side, 1,048,576 pixels total, and at most 256 chunks. The binary file must fit within 64 KiB both before and after re-encoding. The server checks the file signature, dimensions and chunk checksums and removes metadata before decoding. [Pillow](https://pillow.readthedocs.io/en/stable/handbook/image-file-formats.html#png) re-encodes the pixels with transparency. Exporting the question to native JSON returns this normalized image. The plain-text QTI profile returns HTTP 422 for a question containing any widget.

### Check the player locally

From the project root, run `python -m tests.student_math_smoke` in the project environment. The optional check uses an installed standalone `chrome-headless-shell` executable from the shell path or Playwright cache. The `OPENQUIZME_HEADLESS_SHELL` environment variable can specify its path. No browser automation package is required.

The check uses synthetic questions, a temporary profile and a loopback server. It loads the actual student assignment view with a read-only in-memory delivery adapter and checks all ten widget types at widths of 320, 390, 768 and 1,200 CSS pixels. It checks horizontal clipping, zoom and keyboard panning, native MathML, table borders and headers, control names, label sizes and alternate text. It sends no answers. It exercises Chromium only. A screen reader and mobile Safari still need separate verification.

## Score expressions and equations

An authored item uses `itemType` of `ShortAnswer`, string `rubric` and one of two algebra configurations. Test a candidate answer through `POST /api/v1/math/check` with exactly the configuration and key intended for the item.

```json
{
  "config":{"input":"algebra","mode":"equation","variables":["x"]},
  "rubric":"3x/4+2=11",
  "answer":"x=12"
}
```

The result is `{"correct":true}`. For a number question, include the optional `stem` to check an answer such as `x=5`. The grader accepts a matching single-letter label when the question text identifies one unknown. It still checks the required number format and keeps the student's original entry. Use a bare number for an ambiguous prompt or a variable shown only in a diagram. The same endpoint accepts the existing exact number configuration. Invalid or unsupported syntax returns HTTP 422. For student submissions, that error consumes no attempt.

- **Expression** compares expanded polynomial coefficients exactly, using rational arithmetic. Up to four distinct lowercase single-letter variables are permitted. For example, `(x+y)^2` and `x²+2xy+y²` match. This checks equality of value. A question requiring a particular written form such as a factorization needs a separate form rule.
- **Equation** requires one declared variable and exactly one equals sign. It compares real solution sets. `(x-3)^2=0` is equivalent to `x=3`, while `x²=9` also has a negative root. The scorer removes repeated factors, finds common factors, then checks the remaining factors for real roots using Sturm sign changes. Identities and empty solution sets are distinguished. Asking for a numerical solution alone is better served by a number question.
- Use numbers, declared variables, parentheses, arithmetic, implicit multiplication, nonnegative integer powers and division by nonzero constants. Multiplication and division have equal precedence, left to right. Use parentheses to make grouping explicit. Student input is plain math text. The scorer accepts Unicode minus, multiplication and division signs, and superscript digits. It does not parse arbitrary LaTeX, inequality answers, variable denominators, roots as input, functions, scientific notation, systems or complex numbers.
- Limits apply to intermediate results as well as final answers. The maximum length is 180 characters with 100 tokens, 16 nested levels, degree 8, 64 terms and 160-bit coefficient numerators or denominators. Decimal literals are exact. Invalid input is rejected before grading, with no probabilistic fallback.

## Design references and license boundaries

These original renderers and scoring code use the repository's 0BSD license. No third-party widget code, assessment artwork or reference questions are embedded.

- [Khan Academy Perseus](https://github.com/Khan/perseus) lists an MIT license. Its approach to distinct widgets informed the separation between display and response controls. Reuse would require independent dependency and notice review.
- The [SmarterApp TDS Student project](https://github.com/SmarterApp/TDS_Student) identifies the AIR Open Source License v1.0. [Smarter Balanced samples](https://smarterbalanced.org/our-system/students-and-families/samples/) are visual references. We did not establish a standalone, permissively licensed PARCC widget package.
- [SymPy](https://github.com/sympy/sympy/blob/master/LICENSE) uses a BSD license and is a candidate for future extensions. Its [input parser documentation](https://docs.sympy.org/latest/modules/parsing.html) warns about evaluating untrusted strings. An extension could build expressions from a validated syntax tree in an isolated, time-limited process.
- [1EdTech QTI 3](https://www.imsglobal.org/spec/qti/v3p0/impl) includes MathML for presentation. A QTI round trip must distinguish the display from the custom scoring policy. An external importer that cannot represent that policy must reject the unsupported operation.
