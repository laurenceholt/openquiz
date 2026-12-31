import itertools
import json
import xml.etree.ElementTree as ET
from pathlib import Path
from uuid import uuid4

import pytest

from openquizme.math_latex import latex_node
from openquizme.math_render import is_math_subject, render_text, render_widget
from openquizme.scoring import score

EXPR = {"input": "algebra", "mode": "expression", "variables": ["x", "y"]}
EQUATION = {"input": "algebra", "mode": "equation", "variables": ["x"]}


@pytest.mark.parametrize(
    ("key", "answer", "expected"),
    [
        ("(2x+y)^2", "4x²+4xy+y^2", True),
        ("(x-y)(x+y)", "x^2-y^2", True),
        ("x/3+x/6", "0.5*x", True),
        ("-x^2", "(-x)^2", False),
        ("2(x+1)", "2x+2", True),
        ("(x^2-1)", "(x+1)^2", False),
        ("0.1+0.2", "0.3", True),
        ("x/3", "0.3333x", False),
        ("x**2", "x^{2}", True),
        ("3·x−1", "3x-1", True),
        ("0", "x-x", True),
    ],
)
def test_expression(key, answer, expected):
    assert score("ShortAnswer", EXPR, key, answer) is expected


@pytest.mark.parametrize(
    ("key", "answer", "expected"),
    [
        ("3x + 1 = 10", "x=3", True),
        ("x/2=5", "20=2x", True),
        ("x²=2", "(x^2-2)^3=0", True),
        ("x^2=9", "x=3", False),
        ("(x-1)^2=0", "x=1", True),
        ("1=0", "x²=-1", True),
        ("x^4+x^2+1=0", "x^2+1=0", True),
        ("(x^2+1)(x-3)=0", "x=3", True),
        ("(x^2-1)(x-3)=0", "x=3", False),
        ("x=x", "x-x=0", True),
        ("x=x", "x=x+1", False),
        ("0=0", "1=0", False),
        ("x^2=2", "x^2=3", False),
        ("x^8=1", "(x-1)(x+1)=0", True),
    ],
)
def test_equation(key, answer, expected):
    assert score("ShortAnswer", EQUATION, key, answer) is expected


def test_equation_matches_known_real_roots():
    # Build pairs from independent linear factors and an irreducible quadratic.
    examples = []
    for p, m, q in itertools.product(range(3), repeat=3):
        examples.append((f"(x-2)^{p}(x+4)^{m}(x^2+1)^{q}=0", (p > 0, m > 0)))
    for (a, roots), (b, others) in itertools.combinations(examples, 2):
        assert score("ShortAnswer", EQUATION, a, b) == (roots == others)


@pytest.mark.parametrize(
    "answer",
    [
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
        "x" + "^8" * 320,
        "(" * 18 + "x" + ")" * 18,
        "((x+1)^4)^4",
        "1234567890123456789",
        "9999999999999^8",
        "0^0",
        "x^",
        " ",
        3,
    ],
)
def test_invalid_expression_not_scored(answer):
    with pytest.raises(ValueError):
        score("ShortAnswer", EXPR, "x", answer)


def test_equation_mode_and_declared_variables_required():
    for bad in ["x", "x==2", "x=y", "x=1=2", "x=1/(x+1)"]:
        with pytest.raises(ValueError):
            score("ShortAnswer", EQUATION, "x=2", bad)
    with pytest.raises(ValueError):
        score("ShortAnswer", dict(EQUATION, variables=["x", "y"]), "x=y", "x=y")


def test_mathml_stacked_fraction_operators_and_currency():
    nodes = render_text(r"Cost $2 and $4. Compute \(\frac{3}{4}x^2+\sqrt[3]{8}\) and 1/2.")
    assert "".join(s for s in nodes if isinstance(s, str)) == "Cost $2 and $4. Compute  and ."
    assert str(nodes).count("mfrac") == 2 and "msup" in str(nodes) and "mroot" in str(nodes)
    assert "msubsup" in str(render_text("$x_1^2$"))
    assert render_text(r"\[\sqrt{5}\]")[0][1] == {"display": "block"}
    assert render_text("$$x+1$$")[0][1] == {"display": "block"}
    assert render_text("A <b>literal</b>") == ["A <b>literal</b>"]
    assert "mtext" in str(latex_node(r"\left(2\pi r\right) \text{ inches}"))


def test_course_names_match_school_and_student():
    labels = json.loads(Path(__file__).with_name("math-subjects.json").read_text())
    for subject in labels["original"] + labels["additional"]:
        assert is_math_subject(subject), subject
    for subject in labels["other"]:
        assert not is_math_subject(subject), subject


def test_grouping_commas_do_not_merge_coordinates_or_lists():
    for text in ("1,000", "5,100,200", "12,500", "1{,}250"):
        assert latex_node(text)[2] == ["mn", {}, text.replace("{,}", ",")]
    for text, count in (("(3,120)", 1), ("[0, 100]", 1), ("5, 100, 200", 2)):
        assert latex_node(text)[2].count(["mo", {}, ","]) == count


def test_commas_on_both_sides_of_bracketed_operations():
    for raw in ("(8,250 - 1,250)", r"(4 \times 1,250)", "(x - 1,250)"):
        assert ["mn", {}, "1,250"] in latex_node(raw)[2]
    assert ["mo", {}, ","] in latex_node("(-3,120)")[2]


def test_stack_numeric_fractions_without_changing_grouping_or_prices():
    assert str(render_text(r"\(1/2+3/4\)")).count("mfrac") == 2
    assert "mfrac" not in str(render_text(r"\(1/2/3+1/2^2\)"))
    assert "mfrac" not in str(render_text("Use 2/3.5 for the slope."))
    assert "".join(render_text("It costs $5–$7.")) == "It costs $5–$7."


@pytest.mark.parametrize(
    "raw",
    [
        r"\href{a}{b}",
        r"\input{x}",
        r"\frac{2}",
        r"\sqrt[3{x}",
        r"\left(3",
        r"x^2^3",
        r"{}",
        "x" * 513,
        r"\sqrt{" * 19 + "1" + "}" * 19,
    ],
)
def test_invalid_latex(raw):
    with pytest.raises(ValueError):
        latex_node(raw)


def svg(w):
    tag, attrs, source = render_widget(w)
    assert tag == "img" and attrs["alt"]
    return ET.fromstring(source.replace(' xmlns="http://www.w3.org/2000/svg"', ""))


def test_annotated_number_line_has_full_ticks_and_stacked_labels():
    el = svg(
        {
            "kind": "numberLine",
            "minimum": 0,
            "maximum": 1,
            "step": "1/4",
            "points": [{"value": "1/4", "label": "P"}],
        }
    )
    point = el.find("circle")
    assert point is not None
    x = point.get("cx")
    tick = next(t for t in el.findall("line") if t.get("x1") == t.get("x2") == x)
    assert float(tick.get("y2")) - float(tick.get("y1")) > 2 * float(point.get("r"))
    assert [t.text for t in el.findall("text") if t.get("x") == x] == ["1", "4", "P"]


def test_plane_arrows_and_line_clipping():
    el = svg({"kind": "coordinatePlane", "lines": [{"slope": 1, "intercept": 1}]})
    line = el.find('line[@stroke-width="2.3"]')
    grid = el.findall('line[@stroke-width="1"]')
    assert line.get("x1") == grid[0].get("x1") and line.get("y2") == grid[0].get("y1")
    arrows = el.findall('line[@stroke-width="1.9"]')
    assert len(arrows) == 12
    for suffix in ["1", "2"]:
        assert (
            len(
                [
                    a
                    for a in arrows
                    if a.get("x1") == line.get("x" + suffix)
                    and a.get("y1") == line.get("y" + suffix)
                ]
            )
            == 2
        )


def test_table_and_data_figures():
    table = render_widget(
        {
            "kind": "table",
            "headers": ["A", "B"],
            "rows": [[1, r"\(\frac{4}{5}\)"]],
            "rowHeaders": True,
        }
    )
    assert "mfrac" in str(table) and str(table).count("scope") == 3
    assert (
        len(svg({"kind": "areaModel", "rows": 2, "columns": 4, "shaded": 3}).findall("rect")) == 8
    )
    assert len(svg({"kind": "dotPlot", "minimum": 0, "counts": [0, 2, 1]}).findall("circle")) == 3
    bars = svg({"kind": "barChart", "labels": ["<x>", "Dogs"], "values": [1, 2]})
    assert len(bars.findall("rect")) == 2 and bars.find("x") is None


def test_vertical_line_does_not_overprint_a_tick_label():
    plane = svg({"kind": "coordinatePlane", "lines": [{"x": 2, "dashed": True}]})
    line = plane.find('line[@stroke-width="2.3"]')
    assert line.get("x1") == line.get("x2") and line.get("stroke-dasharray")
    assert len([t for t in plane.findall("text") if t.text == "2"]) == 2
    assert all(t.get("x") != line.get("x1") for t in plane.findall("text"))


@pytest.mark.parametrize(("shape", "element"), [("strip", "rect"), ("circle", "path")])
def test_fraction_wholes(shape, element):
    figure = svg({"kind": "fractionModel", "shape": shape, "parts": 4, "wholes": 2, "shaded": 5})
    regions = figure.findall(element)
    assert len(regions) == 8
    assert [r.get("fill") != "white" for r in regions] == [True] * 5 + [False] * 3


def test_box_plot_positions():
    q = {
        "kind": "boxPlot",
        "minimum": 0,
        "maximum": 10,
        "low": 1,
        "q1": 2,
        "median": 4,
        "q3": 7,
        "high": 9,
    }
    el = svg(q)
    box = el.find("rect")
    median = el.find('line[@stroke-width="2.5"]')
    ticks = [n for n in el.findall("text") if n.text.isdigit()]
    assert ticks[2].get("x") == box.get("x")
    assert ticks[4].get("x") == median.get("x1")
    assert float(ticks[7].get("x")) == float(box.get("x")) + float(box.get("width"))
    for bad in ({"median": 8}, {"high": 11}, {"q1": "1.001"}):
        with pytest.raises(ValueError):
            render_widget({**q, **bad})


def test_histogram_contiguous_intervals_and_stacked_labels():
    figure = svg({"kind": "histogram", "minimum": 0, "binWidth": "1/4", "counts": [2, 4, 1, 3]})
    bars = figure.findall("rect")
    assert len(bars) == 4
    assert float(bars[0].get("height")) * 2 == float(bars[1].get("height"))
    assert float(bars[0].get("x")) + float(bars[0].get("width")) == float(bars[1].get("x"))
    assert not any("/" in t.text for t in figure.findall("text"))
    vertical = svg({"kind": "barChart", "step": "1/4", "values": ["1/2"], "labels": ["A"]})
    assert not any("/" in t.text for t in vertical.findall("text"))


@pytest.mark.parametrize(
    "widget",
    [
        {"kind": "numberLine", "step": "1/0"},
        {"kind": "numberLine", "step": 0.001},
        {"kind": "numberLine", "points": [{"value": 11}]},
        {"kind": "coordinatePlane", "points": [{"x": 3, "y": 12}]},
        {"kind": "coordinatePlane", "lines": [{"slope": 1, "intercept": 20}]},
        {"kind": "coordinatePlane", "lines": [{"x": 6}]},
        {"kind": "coordinatePlane", "lines": [{"x": 2, "slope": 3, "intercept": 0}]},
        {"kind": "table", "headers": ["A", "B"], "rows": [[1]]},
        {"kind": "areaModel", "rows": 2, "columns": 3, "shaded": 7},
        {"kind": "dotPlot", "minimum": 0, "counts": [-1, 2]},
        {"kind": "histogram", "minimum": 0, "binWidth": 0, "counts": [1, 2]},
        {"kind": "histogram", "minimum": 0, "binWidth": 5, "counts": [-1, 2]},
        {"kind": "fractionModel", "shape": "circle", "parts": 3, "wholes": 2, "shaded": 7},
        {"kind": "barChart", "step": "1/4", "values": [3], "labels": ["A"]},
        {"kind": "barChart", "labels": ["A"], "values": [9], "maximum": 5},
        {"kind": "barChart", "labels": ["A"], "values": [1], "onclick": "x"},
    ],
)
def test_widget_rejects_unsafe_or_misleading_parameters(widget):
    with pytest.raises(ValueError):
        render_widget(widget)


def test_math_tools(s):
    s.connect()
    cmd = {"config": EQUATION, "rubric": "2x+1=7", "answer": "x=3"}
    assert s.call("agent", "/math/check", "POST", cmd) == {"correct": True}
    s.call("teacher", "/math/check", "POST", {**cmd, "answer": "2/x=1"}, 422)
    s.call("student", "/math/check", "POST", cmd, 403)
    view = {"text": "Evaluate", "latex": r"\frac{3}{4}", "widgets": [{"kind": "numberLine"}]}
    result = s.call("teacher", "/math/preview", "POST", view)
    assert "mfrac" in str(result) and "img" in str(result)
    s.call("agent", "/math/preview", "POST", {"latex": r"\input{bad}"}, 422)
    s.call("student", "/math/preview", "POST", view, 403)


def test_algebra_assignment_uses_preview_layout_and_scoring(s):
    s.connect()
    course = "/classes/" + s.call("teacher", "/classes")["data"][0]["id"]
    learner = s.call("student", "/me")["personId"]
    item = {
        "subject": "Mathematics",
        "grade": "8",
        "itemType": "ShortAnswer",
        "stem": r"Write an equation with the same solutions as \(3x=9\).",
        "config": EQUATION,
        "rubric": "x=3",
        "widgets": [{"kind": "coordinatePlane", "lines": [{"slope": 3, "intercept": -9}]}],
    }
    preview = s.call("agent", "/math/preview", "POST", {"widgets": item["widgets"]})
    s.call("agent", "/questions", "POST", {**item, "rubric": "x=1/x"}, 422, "invalid")
    qid = s.call("agent", "/questions", "POST", item, 201, "author")["itemId"]
    policy = {"title": "Equations", "itemIds": [qid], "learnerIds": [learner]}
    assignment = s.call("agent", course + "/assignments", "POST", policy, 201, "assign")
    path = course + "/practice/" + assignment["id"]
    (question,) = s.call("student", path)["items"]
    assert "rubric" not in question
    assert "math" in str(question["layout"]["body"])
    assert preview["body"][0] in question["layout"]["body"]
    body = {"itemId": qid, "submissionId": str(uuid4()), "answer": "1/x=1"}
    s.call("student", path + "/responses", "POST", body, 422)
    body["answer"] = "(x-3)^2=0"
    result = s.call("student", path + "/responses", "POST", body, 201)
    assert result["correct"] and result["attemptNumber"] == 1
