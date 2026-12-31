"""Finish and timeout use real school routes and a disposable class."""

import os

import pytest

from tests.test_api import classroom, person
from tests.test_corrections import export
from tests.test_delivery import make, submission
from tests.test_english import CITY, WRITING, create

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School service")
NUMBER = {
    **CITY,
    "subject": "Mathematics",
    "stem": "What is 2 + 3?",
    "config": {"forms": ["integer"], "unit": ""},
    "rubric": "5",
}
FINISH = {"runNumber": 1, "blankCount": 1}


@pytest.fixture
def course(s):
    s.connect()
    return classroom(s), person(s, "student"), create(s, NUMBER)


def answer(s, work, q, who="student", value="5"):
    return s.call(who, work + "/responses", "POST", submission(q, value), 201)


def test_finish_blank_number_keeps_real_answers_only_and_counts_both_students(s, course):
    cl, learner, q = course
    other = create(s, {**NUMBER, "stem": "What is 4 + 1?"})
    path, work, _ = make(
        s,
        course,
        mode="assessment",
        itemIds=[q, other],
        learnerIds=[learner, person(s, "classmate")],
    )
    for item in (q, other):
        answer(s, work, item, "classmate")
    answer(s, work, q)
    s.call("student", work + "/drafts/" + other, "PUT", {"answer": "5", "version": 0})
    assert s.call("teacher", path + "/grid")["averagePercent"] == 100
    finish = work + "/finish"
    s.call("teacher", finish, "POST", FINISH, 403)
    s.call("student", finish, "POST", {**FINISH, "blankCount": 2}, 409)
    for _ in range(2):
        assert s.call("student", finish, "POST", FINISH)["finished"]
    s.call("student", work + "/responses", "POST", submission(other), 409)
    s.call("student", work + "/drafts/" + other, "PUT", {"answer": "5", "version": 1}, 409)
    view = s.call("student", work)
    assert view["finished"] and view["answeredCount"] == 1 and not view["drafts"]
    assert view["pointsEarned"] == 1 and view["pointsPossible"] == 2
    assert len(view["responses"]) == 1 and not view["solutions"]
    assert s.call("student", cl + "/practice")["data"][0]["finished"]
    grid = s.call("teacher", path + "/grid")
    row = next(r for r in grid["rows"] if r["learnerId"] == learner)
    assert row["pointsEarned"] == 1 and list(row["answers"]) == [q]
    assert grid["averagePercent"] == 75
    assert s.call("teacher", path)["endedLearnerIds"] == [learner]
    assert export(s, cl, path) == ("2", {"student": "1", "classmate": "2"})
    s.call("teacher", path + "/learners/" + learner + "/restarts", "POST", {"runNumber": 1})
    s.call("student", finish, "POST", FINISH, 409)
    assert not s.call("student", work)["finished"]


def test_blank_written_does_not_need_mark_but_requires_release(s, course):
    _, _, q = course
    path, work, _ = make(s, course, mode="assessment", itemIds=[q, create(s, WRITING)])
    answer(s, work, q)
    s.call("student", work + "/finish", "POST", FINISH)
    assert s.call("student", work)["pointsEarned"] is None
    assert s.call("teacher", path + "/grid")["averagePercent"] == 20
    s.call("teacher", path + "/release-scores", "POST")
    view = s.call("student", work)
    assert view["pointsEarned"] == 1 and view["pointsPossible"] == 5
    assert not view["waitingForTeacher"] and WRITING["rubric"] not in str(view)


def test_real_writing_still_needs_mark_with_other_blank(s, course):
    _, _, q = course
    essay = create(s, {**WRITING, "subject": "Mathematics", "stem": "Show your steps."})
    path, work, _ = make(s, course, mode="assessment", itemIds=[q, essay])
    assert s.call("student", work)["items"][1]["subject"] == "Mathematics"
    response = answer(s, work, essay, value="2 × 3/4 = 1.5")
    s.call("student", work + "/finish", "POST", FINISH)
    assert s.call("teacher", path + "/grid")["averagePercent"] is None
    assert s.call("student", work)["waitingForTeacher"]
    s.call("teacher", path + "/release-scores", "POST", None, 409)
    s.call("teacher", path + "/reviews/" + response["id"], "PUT", {"points": 3})
    s.call("teacher", path + "/release-scores", "POST")
    assert s.call("student", work)["pointsEarned"] == 3


@pytest.mark.parametrize("timer", [True, False])
def test_time_ends_with_blank_and_no_finish_request(s, course, timer):
    cl, _, q = course
    path, work, task = make(
        s,
        course,
        mode="assessment",
        itemIds=[q, create(s, NUMBER)],
        **({"timeLimitMinutes": 1} if timer else {}),
    )
    s.call("student", work + "/start", "POST")
    answer(s, work, q)
    if timer:
        s.sql(
            "UPDATE assessment_registration SET opened_at=now()-interval '5 minutes' WHERE assignment_id=$1",
            task["id"],
        )
    else:
        s.sql(
            "UPDATE assessment_form SET closes_at=now()-interval '1 minute' WHERE id=$1", task["id"]
        )
    grid = s.call("teacher", path + "/grid")
    assert grid["averagePercent"] == 50 and grid["rows"][0]["pointsEarned"] == 1
    assert s.call("student", cl + "/practice")["data"][0]["finished"]
    view = s.call("student", work)
    assert view["pointsEarned"] == 1 and view["finished"] and view["answeredCount"] == 1
    s.call("student", work + "/responses", "POST", submission(q), 409)
    if timer:
        s.call("teacher", path + "/learners/" + course[1], "PATCH", {"extraMinutes": 15})
        assert not s.call("student", work)["finished"]
        assert s.call("teacher", path + "/grid")["averagePercent"] is None


def test_never_opened_closed_quiz_counts_zero_without_exposing_questions(s, course):
    cl, _, _ = course
    path, work, task = make(s, course, mode="assessment")
    s.sql("UPDATE assessment_form SET closes_at=now()-interval '1 minute' WHERE id=$1", task["id"])
    row = s.call("student", cl + "/practice")["data"][0]
    assert row["finished"] and not row["hasWork"] and row["pointsEarned"] == 0
    assert s.call("teacher", path + "/grid")["averagePercent"] == 0
    s.call("student", work, status=409)


def test_all_blank_zero_and_paused_cannot_finish(s, course):
    cl, learner, _ = course
    path, work, _ = make(s, course, mode="assessment")
    adjust = path + "/learners/" + learner
    s.call("teacher", adjust, "PATCH", {"paused": True})
    s.call("student", work + "/finish", "POST", FINISH, 409)
    s.call("teacher", adjust, "PATCH", {"paused": False})
    s.call("student", work + "/finish", "POST", FINISH)
    assert s.call("teacher", path + "/grid")["averagePercent"] == 0
    assert s.call("student", work)["pointsEarned"] == 0
    assert export(s, cl, path) == ("1", {"student": "0"})


@pytest.mark.parametrize("ending", ["hand-in", "timeout"])
def test_cancel_and_reopen_preserve_results_without_student_access(s, course, ending):
    cl, learner, first = course
    other = person(s, "classmate")
    second = create(s, {**NUMBER, "stem": "What is 1 + 4?"})
    path, work, task = make(
        s, course, mode="assessment", itemIds=[first, second], learnerIds=[learner, other]
    )
    for item in (first, second):
        answer(s, work, item, "classmate")
    answer(s, work, first)
    if ending == "hand-in":
        s.call("student", work + "/finish", "POST", FINISH)
    else:
        s.sql(
            "UPDATE assessment_registration SET closes_at=now()-interval '1 minute' "
            "WHERE assignment_id=$1 AND learner_id=$2",
            task["id"],
            learner,
        )

    def results():
        grid = s.call("teacher", path + "/grid")
        totals = {row["learnerId"]: row["pointsEarned"] for row in grid["rows"]}
        return grid["averagePercent"], totals, s.call("teacher", path)["endedLearnerIds"]

    before = results()
    assert before == (75, {learner: 1, other: 2}, [learner])
    for status in ("cancelled", "active"):
        task = s.call("teacher", path, "PATCH", {"version": task["version"], "status": status})
        assert results() == before
        assert task["endedLearnerIds"] == [learner]
        if status == "cancelled":
            assert not s.call("student", cl + "/practice")["data"]
            s.call("student", work, status=404)
            s.call("student", work + "/responses", "POST", submission(second), 404)
    assert s.call("student", work)["pointsEarned"] == 1


@pytest.mark.parametrize("timer", [False, True], ids=["closes", "timer"])
def test_cancellation_stops_deadlines_until_reopened(s, course, timer):
    cl, learner, first = course
    second = create(s, {**NUMBER, "stem": "What is 4 + 1?"})
    full, absent = person(s, "classmate"), person(s, "outside")
    s.sql(
        """INSERT INTO organization_person_role(school_id,class_id,person_id,role)
           SELECT school_id,$1,id,'student' FROM person WHERE id=$2""",
        cl.split("/")[-1],
        absent,
    )
    path, work, task = make(
        s,
        course,
        mode="assessment",
        itemIds=[first, second],
        wholeClass=True,
        **({"timeLimitMinutes": 10} if timer else {}),
    )
    for who in ("student", "classmate"):
        s.call(who, work + "/start", "POST")
        answer(s, work, first, who)
    answer(s, work, second, "classmate")

    def change(**values):
        nonlocal task
        task = s.call("teacher", path, "PATCH", {"version": task["version"], **values})

    def results():
        grid = s.call("teacher", path + "/grid")
        totals = {r["learnerId"]: r["pointsEarned"] for r in grid["rows"]}
        ended = s.call("teacher", path)["endedLearnerIds"]
        return grid["averagePercent"], totals, set(ended)

    before = (100, {learner: None, full: 2, absent: None}, set())
    assert results() == before
    # Move the two starts or the shared close near now, then let real time pass.
    if timer:
        s.sql(
            """UPDATE assessment_registration SET opened_at=now()-interval '598 seconds'
                 WHERE assignment_id=$1 AND opened_at IS NOT NULL""",
            task["id"],
        )
    else:
        s.sql(
            "UPDATE assessment_form SET closes_at=now()+interval '2 seconds' WHERE id=$1",
            task["id"],
        )
    change(status="cancelled")
    assert results() == before
    s.sql("SELECT pg_sleep(2.01)")
    assert results() == before

    def deadline_as_of():
        return s.sql("SELECT deadline_as_of FROM assessment_form WHERE id=$1", task["id"])

    original = deadline_as_of()
    assert original
    for edit in ({"status": "cancelled"}, {"title": "Revised title"}):
        change(**edit)
        assert deadline_as_of() == original and results() == before
    for who in ("student", "classmate", "outside"):
        assert not s.call(who, cl + "/practice")["data"]
        s.call(who, work, status=404)
        s.call(who, work + "/responses", "POST", submission(second), 404)
    change(status="active")
    after = (
        75 if timer else 50,
        {learner: 1, full: 2, absent: None if timer else 0},
        {full, learner} if timer else {full, learner, absent},
    )
    assert deadline_as_of() is None and results() == after
    change(status="cancelled")
    assert deadline_as_of() > original and results() == after


def test_marking_cancelled_writing_still_changes_points(s, course):
    _, _, first = course
    writing = create(s, WRITING)
    path, work, task = make(s, course, mode="assessment", itemIds=[first, writing])
    response = answer(s, work, writing, value="This is my explanation.")
    s.call("student", work + "/finish", "POST", FINISH)
    s.call("teacher", path, "PATCH", {"version": task["version"], "status": "cancelled"})
    assert s.call("teacher", path + "/grid")["averagePercent"] is None
    s.call("teacher", path + "/reviews/" + response["id"], "PUT", {"points": 3})
    grid = s.call("teacher", path + "/grid")
    assert grid["rows"][0]["pointsEarned"] == 3 and grid["averagePercent"] == 60


def test_cancel_mid_quiz_explains_only_to_registered_student(s, course):
    _, _, item = course
    path, work, task = make(s, course)
    assert s.call("student", work)["items"]
    s.call("teacher", path, "PATCH", {"version": task["version"], "status": "cancelled"})
    for who, why in (
        ("student", "Your teacher has cancelled this assignment."),
        ("classmate", "Resource not found in your current class or school"),
    ):
        error = s.call(who, work + "/responses", "POST", submission(item), 404)
        assert error["detail"] == why
        assert s.call(who, work, status=404) == error
