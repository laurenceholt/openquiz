"""Assignment-local key changes against a disposable school."""

import csv
import io
import os
from uuid import UUID

import pytest

from tests.test_api import classroom, items, person
from tests.test_delivery import make, submission

pytestmark = pytest.mark.skipif(os.environ.get("OQ_TYPESCRIPT") != "1", reason="School service")


def test_regrade_labeled_numeric_response(s):
    from tests.test_english import CITY, create, deliver

    s.connect()
    q = create(
        s,
        {
            **CITY,
            "subject": "Mathematics",
            "stem": "Solve 2t=10.",
            "config": {"forms": ["integer"], "unit": ""},
            "rubric": "6",
        },
    )
    path, practice = deliver(s, [q])
    response = submission(q, "t=5")
    assert not s.call("student", practice + "/responses", "POST", response, 201)["correct"]
    url, body, plan = preview(s, path, q, rubric="5")
    assert plan["changedMarks"] == 1
    assert s.call("teacher", url, "POST", body)["changedMarks"] == 1
    assert s.call("student", practice + "/responses", "POST", response)["correct"]


@pytest.fixture
def quiz(s):
    s.connect()
    cl = classroom(s)
    q = items(s, itemType="ShortAnswer")[0]["id"]
    learner = person(s, "student")
    return cl, learner, q


def preview(s, path, q, action="key", rubric="4", who="teacher"):
    url = path + "/items/" + q + "/corrections"
    body = {"action": action, "rubric": rubric}
    plan = s.call(who, url + "/preview", "POST", body)
    return url, {**body, "preview": plan["preview"]}, plan


def export(s, cl, path):
    s.sql(
        "UPDATE organization SET roster_source_id='north' WHERE id=$1",
        UUID(s.call("teacher", "/me")["schoolId"]),
    )
    s.sql("UPDATE course_section SET external_id='m6' WHERE id=$1", UUID(cl.split("/")[-1]))
    for who in ("student", "classmate"):
        s.sql("UPDATE person SET external_id=$1 WHERE id=$2", who, UUID(person(s, who)))
    data = s.call(
        "teacher",
        path + "/exports/oneroster",
        "POST",
        {
            "categorySourcedId": "general",
            "academicSessionSourcedId": "term",
            "fallbackDueDate": "2099-11-01",
        },
    )
    (line,) = csv.DictReader(io.StringIO(data["lineItemsCsv"]))
    return line["resultValueMax"], {
        r["studentSourcedId"]: r["score"] for r in csv.DictReader(io.StringIO(data["resultsCsv"]))
    }


def test_new_key_before_and_after_with_audit(s, quiz):
    cl, learner, q = quiz
    path, practice, t = make(s, quiz, wholeClass=True)
    _, control, _ = make(s, quiz)
    before = submission(q, "4")
    mark = s.call("student", practice + "/responses", "POST", before, 201)
    assert not mark["correct"]
    url, body, plan = preview(s, path, q)
    assert plan["changedMarks"] == 1 and s.call("student", practice)["correctCount"] == 0
    s.call("student", url, "POST", body, 403)
    s.call("teacher2", url, "POST", body, 404)
    s.call("teacher", url, "POST", {**body, "rubric": "6"}, 409)
    assert s.call("teacher", url, "POST", body)["changedMarks"] == 1
    s.call("teacher", url, "POST", body, 409)
    assert s.call("student", practice + "/responses", "POST", before)["correct"]
    assert s.call("classmate", practice + "/responses", "POST", submission(q, "4.0"), 201)[
        "correct"
    ]
    assert not s.call("student", control + "/responses", "POST", submission(q, "4"), 201)["correct"]
    grid = s.call("teacher", path + "/grid")
    assert all(r["answers"][q]["correct"] for r in grid["rows"])
    first = next(r for r in grid["rows"] if r["learnerId"] == learner)["answers"][q]
    assert first["originalCorrect"] is False
    for who in ("student", "classmate"):
        result = s.call(who, practice)
        assert result["correctCount"] == 1 and "rubric" not in str(result)
    assert s.call("teacher", cl + "/progress", assignmentId=t["id"])["data"][0]["firstCorrect"] == 2
    assert export(s, cl, path) == ("1", {"student": "1", "classmate": "1"})
    log = s.call(
        "admin", "/admin/events/users", assignmentId=t["id"], personId=person(s, "teacher")
    )["data"]
    assert any(
        e["action"] == "correct_question"
        and e["outcome"] == 200
        and e["itemId"] == q
        and e["occurredAt"]
        for e in log
    )
    assert (
        s.sql("SELECT score_value FROM assessment_item_response WHERE id=$1", UUID(mark["id"])) == 0
    )


def test_credit_omit_override_and_stale_preview(s, quiz):
    cl, learner, q = quiz
    other = items(s, itemType="MultipleChoice")[0]["id"]
    path, practice, _t = make(s, quiz, wholeClass=True, itemIds=[q, other], mode="assessment")
    url, body, plan = preview(s, path, q, "credit", None)
    assert plan["changedMarks"] == 2
    r = s.call("student", practice + "/responses", "POST", submission(q, "4"), 201)
    review = path + "/reviews/" + r["id"]
    s.call("teacher", review, "PUT", {"override": 0, "feedback": "check_units"})
    s.call("teacher", url, "POST", body, 409)
    url, body, plan = preview(s, path, q, "credit", None, "agent")
    assert plan["changedMarks"] == 1 and plan["protectedMarks"] == 1
    s.call("agent", url, "POST", body)
    assert s.call("classmate", practice)["correctCount"] is None
    for who in ("student", "classmate"):
        answer = s.call("teacher", "/items/" + other)["rubric"]
        s.call(who, practice + "/responses", "POST", submission(other, answer), 201)
    assert s.call("student", practice)["correctCount"] == 1
    assert s.call("classmate", practice)["correctCount"] == 2
    assert export(s, cl, path) == ("2", {"student": "1", "classmate": "2"})
    assert s.sql("SELECT count(*) FROM assessment_item_response WHERE item_id=$1", UUID(q)) == 1
    url, body, plan = preview(s, path, q, "omit", None)
    assert plan["changedMarks"] == 2
    s.call("teacher", url, "POST", body)
    assert s.call("agent", path + "/grid")["itemIds"] == [other]
    assert s.call("teacher", path)["itemIds"] == [other]
    for who in ("student", "classmate"):
        result = s.call(who, practice)
        assert result["correctCount"] == result["itemCount"] == result["answeredCount"] == 1
        assert [i["id"] for i in result["items"]] == [other]
    assert export(s, cl, path) == ("1", {"student": "1", "classmate": "1"})
    assert s.call("teacher", path + "/follow-up", learnerId=learner)["status"] == "all_correct"
    url, body, plan = preview(s, path, q)
    s.call("teacher", url, "POST", body)
    cell = next(r for r in s.call("teacher", path + "/grid")["rows"] if r["learnerId"] == learner)[
        "answers"
    ][q]
    assert cell["correct"] is False and cell["feedback"] == "check_units" and cell["override"] == 0
    assert s.call("teacher", review, "PUT", {})["correct"]
    assert s.call("student", practice)["correctCount"] == 2


def test_invalid_keys_and_all_omitted(s, quiz):
    cl, _learner, q = quiz
    path, practice, _t = make(s, quiz)
    url = path + "/items/" + q + "/corrections"
    for bad in ("nonsense", None, ["x"]):
        s.call("teacher", url + "/preview", "POST", {"action": "key", "rubric": bad}, 422)
    url, body, _ = preview(s, path, q, "omit", None)
    s.call("teacher", url, "POST", body)
    assert s.call("teacher", path + "/grid")["itemIds"] == []
    assert s.call("student", practice)["items"] == []
    s.call("student", practice + "/responses", "POST", submission(q), 404)
    assert export(s, cl, path) == ("0", {})
