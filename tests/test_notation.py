"""Run common student notation through both school scorers."""

import pytest

from openquizme.scoring import score
from tests.test_english import CITY, create, deliver, submission


@pytest.mark.parametrize(
    "answer,key,form,unit",
    [
        ("1,200", "1200", "integer", ""),
        ("1200.0", "1200", "integer", ""),
        ("$1200", "1200", "integer", "dollars"),
        ("1200 cm", "1200", "integer", "cm"),
        ("½", "1/2", "fraction", ""),
        ("1½", "1 1/2", "mixed", ""),
        ("50%", "50", "integer", "%"),
        ("–4", "-4", "integer", ""),
        ("- 4", "-4", "integer", ""),
        ("2X+6", "2x+6", "algebra", ""),
    ],
)
def test_student_notation(s, answer, key, form, unit):
    s.connect()
    cfg = (
        {"input": "algebra", "variables": ["x"], "mode": "expression"}
        if form == "algebra"
        else {"forms": [form], "unit": unit}
    )
    q = create(s, {**CITY, "subject": "Mathematics", "config": cfg, "rubric": key})
    _, work = deliver(s, [q])
    assert s.call("student", work + "/responses", "POST", submission(q, answer), 201)["correct"]
    assert score("ShortAnswer", cfg, key, answer)


def test_ambiguous_answer_costs_nothing(s):
    s.connect()
    cfg = {"forms": ["integer", "mixed"], "unit": ""}
    q = create(s, {**CITY, "subject": "Mathematics", "config": cfg, "rubric": "1200"})
    _, work = deliver(s, [q])
    for answer, hint in [
        ("1-1/2", "space"),
        ("50%", "without units"),
        ("1200 cm", "without units"),
        ("$1200", "without units"),
        ("12,00", "number"),
        ("1.2", "whole"),
    ]:
        with pytest.raises(ValueError):
            score("ShortAnswer", cfg, "1200", answer)
        result = s.call("student", work + "/responses", "POST", submission(q, answer), 422)
        assert hint in str(result).lower()
    assert (
        s.call("student", work + "/responses", "POST", submission(q, "1200"), 201)["attemptNumber"]
        == 1
    )


def test_single_unknown_numeric_assignment(s):
    s.connect()
    stem = r"Solve \(2x+4=14\)."
    cfg = {"forms": ["integer"], "unit": ""}
    q = create(s, {**CITY, "subject": "Mathematics", "stem": stem, "config": cfg, "rubric": "5"})
    path, work = deliver(s, [q])
    for raw in ("y=5", "2x+4=14", "x=5=5", "x=2+3", "x=5/1"):
        s.call("student", work + "/responses", "POST", submission(q, raw), 422)
    raw = "x = 5"
    result = s.call("student", work + "/responses", "POST", submission(q, raw), 201)
    assert result["correct"] and result["attemptNumber"] == 1
    assert s.call("teacher", path + "/grid")["rows"][0]["answers"][q]["answer"] == raw


def test_numeric_assignment_requires_one_matching_unknown(s):
    s.connect()
    cfg = {"forms": ["integer", "fraction"], "unit": ""}
    for stem, answer, expected in [
        ("Solve 2x + 4 = 14.", "X=5", True),
        ("Solve 2x + 4 = 14.", "x=7", False),
        ("Find the value of a.", "a = 5", True),
        ("Solve for y.", "x=5", None),
        ("Solve x+y=5.", "x=5", None),
        ("Find a and x.", "x=5", None),
        ("Solve for x in xy = 5.", "x=5", None),
        ("Calculate 1 x 5.", "x=5", None),
        ("Solve x + a = 8.", "x=5", None),
        ("Compute 2 + 3.", "x=5", None),
        ("A jar has five coins. How many coins?", "a=5", None),
        ("Solve for n.", "n=5/1", True),
        (r"Solve \(\frac{t}{5}=1\).", "t = 5", True),
        ("Solve for n.", "n = 5=5", None),
    ]:
        body = {"stem": stem, "config": cfg, "rubric": "5", "answer": answer}
        if expected is None:
            s.call("agent", "/math/check", "POST", body, 422)
            with pytest.raises(ValueError):
                score("ShortAnswer", cfg, "5", answer, stem=stem)
        else:
            assert s.call("agent", "/math/check", "POST", body)["correct"] is expected
            assert score("ShortAnswer", cfg, "5", answer, stem=stem) is expected
