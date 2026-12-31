"""Answer policy is enforced by the school, including on submission replay."""

import os

import pytest

from tests.test_delivery import course, make  # noqa: F401
from tests.test_english import CITY, create, deliver, submission

pytestmark = pytest.mark.skipif(not os.getenv("OQ_TYPESCRIPT"), reason="school delivery")
WHY = "It is on the Seine."
SOLUTION = {"answer": "Paris", "explanation": WHY}


def question(s):
    return create(s, {**CITY, "explanation": WHY})


def test_reveal_after_last_attempt_not_before(s):
    s.connect()
    q = question(s)
    path, work = deliver(s, [q], maxAttempts=2)
    assert s.call("teacher", path + "/grid")["solutions"][q] == SOLUTION
    assert WHY not in str(s.call("student", work))
    for i in (1, 2):
        body = submission(q, "Rome")
        result = s.call("student", work + "/responses", "POST", body, 201)
        assert result.get("solution") == (SOLUTION if i == 2 else None)
        assert s.call("student", work)["solutions"].get(q) == result.get("solution")
        assert s.call("student", work + "/responses", "POST", body) == result
    _p, w = deliver(s, [q], maxAttempts=3)
    assert (
        s.call("student", w + "/responses", "POST", submission(q, "PARIS"), 201)["solution"]
        == SOLUTION
    )


@pytest.mark.parametrize(
    "mode,when,expected",
    [
        ("assessment", "complete", True),
        ("practice", "never", False),
        ("assessment", "never", False),
        ("assessment", None, False),
        ("practice", "closed", False),
    ],
)
def test_separate_from_score(s, mode, when, expected):
    s.connect()
    q = question(s)
    path, work = deliver(s, [q], mode=mode, scoreRelease="manual", answerRelease=when)
    body = submission(q, "Rome")
    mark = s.call("student", work + "/responses", "POST", body, 201)
    assert mark["correct"] is None
    assert (WHY in str(mark)) == expected
    assert (WHY in str(s.call("student", work))) == expected
    s.call("teacher", path + "/release-scores", "POST")
    assert (WHY in str(s.call("student", work))) == (when is None or expected)
    assert (WHY in str(s.call("student", work + "/responses", "POST", body))) == (
        when is None or expected
    )


def test_closed_waits_for_last_extension(s, course):  # noqa: F811
    cl, kid, _ = course
    q = question(s)
    _path, work, task = make(s, (cl, kid, q), mode="assessment", wholeClass=True)
    assert task["answerRelease"] == "closed"
    body = submission(q, "Rome")
    assert WHY not in str(s.call("student", work + "/responses", "POST", body, 201))
    s.sql("UPDATE assessment_form SET closes_at=now()-interval '2 minutes' WHERE id=$1", task["id"])
    s.sql(
        "UPDATE assessment_registration SET closes_at=now()+interval '3 minutes' WHERE assignment_id=$1 AND learner_id<>$2",
        task["id"],
        kid,
    )
    assert WHY not in str(s.call("student", work))
    s.sql("UPDATE assessment_registration SET closes_at=NULL WHERE assignment_id=$1", task["id"])
    assert s.call("student", work)["solutions"][q] == SOLUTION
    make(s, course, mode="assessment", answerRelease="question", status=422)
