"""Changes to the roster and individual work on a live school assignment."""

import os
from datetime import UTC, datetime, timedelta

import pytest

from tests.test_api import classroom, items, person
from tests.test_delivery import make, submission

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School service")


@pytest.fixture
def course(s):
    s.connect()
    return classroom(s), person(s, "student"), items(s, itemType="ShortAnswer")[0]["id"]


def join(s, cl):
    kid = s.call(
        "admin",
        "/admin/people",
        "POST",
        {"role": "student", "externalId": "new-student-15", "displayName": "Lark Fictional"},
    )["id"]
    s.call("admin", "/admin" + cl + "/learners/" + kid, "PUT", status=204)
    return kid


def test_change_recipients(s, course):
    cl, learner, q = course
    path, work, _ = make(s, course, wholeClass=True, timeLimitMinutes=15)
    kid = join(s, cl)
    url = path + "/learners/" + kid
    assert kid not in s.call("teacher", path)["learnerIds"]
    s.call(
        "teacher",
        cl + "/learners/" + kid + "/accommodations",
        "PUT",
        {"extraMinutes": 0, "extraPercent": 50, "allowPaste": True},
    )
    s.call("student", url, "PUT", status=403)
    s.call("teacher2", url, "PUT", status=404)
    for actor in ("teacher", "agent"):
        assert s.call(actor, url, "PUT")["assigned"]
    assert s.call("teacher", url)["extraMinutes"] == 8
    assert kid in s.call("teacher", path)["learnerIds"]
    s.call("student", work + "/start", "POST")
    s.call("student", work + "/responses", "POST", submission(q), 201)
    url = path + "/learners/" + learner
    for actor in ("teacher", "agent"):
        assert not s.call(actor, url, "DELETE")["assigned"]
    assert learner not in s.call("teacher", path)["learnerIds"]
    assert learner not in [row["learnerId"] for row in s.call("agent", path + "/grid")["rows"]]
    assert not s.call("student", cl + "/practice")["data"]
    s.call("student", work, status=404)
    s.call("student", work + "/responses", "POST", submission(q), 404)
    assert s.call("classmate", work + "/start", "POST")["answeredCount"] == 0
    s.call("teacher", url, "PUT")
    assert s.call("student", work)["answeredCount"] == 1


def test_new_enrolment(s, course):
    cl, _, _ = course
    path, _, task = make(s, course, wholeClass=True, autoEnroll=True)
    other, _, _ = make(s, course, wholeClass=True)
    kid = join(s, cl)
    assert task["autoEnroll"]
    assert kid in s.call("agent", path)["learnerIds"]
    assert kid not in s.call("teacher", other)["learnerIds"]


def test_personal_due_date(s, course):
    _, learner, _ = course
    due = datetime.now(UTC).replace(microsecond=0) + timedelta(days=2)
    later = due + timedelta(days=1)
    path, work, _ = make(s, course, wholeClass=True, dueAt=due.isoformat())
    url = path + "/learners/" + learner
    s.call("student", url, "PATCH", {"dueAt": later.isoformat()}, 403)
    s.call("teacher2", url, "PATCH", {"dueAt": later.isoformat()}, 404)
    s.call("agent", url, "PATCH", {"dueAt": later.isoformat()})
    s.call("teacher", url, "PATCH", {"extraMinutes": 5})
    assert datetime.fromisoformat(s.call("student", work)["dueAt"]) == later
    assert datetime.fromisoformat(s.call("classmate", work)["dueAt"]) == due
    s.call("teacher", url, "PATCH", {"dueAt": None})
    assert datetime.fromisoformat(s.call("student", work)["dueAt"]) == due


def test_restart_keeps_original_work_and_isolates_retries(s, course):
    from tests.test_records import finish, prepare

    cl, learner, q = course
    path, work, _ = make(s, course, wholeClass=True, mode="assessment", timeLimitMinutes=10)
    url = path + "/learners/" + learner + "/restarts"
    for actor in ("student", "classmate"):
        s.call(actor, work + "/start", "POST")
    body = submission(q, "3")
    first = s.call("student", work + "/responses", "POST", body, 201)
    review = path + "/reviews/" + first["id"]
    s.call("teacher", review, "PUT", {"override": 1, "feedback": "well_done"})
    s.call("classmate", work + "/responses", "POST", submission(q), 201)
    for actor, code in (("student", 403), ("teacher2", 404)):
        s.call(actor, url, status=code)
        s.call(actor, url, "POST", {"runNumber": 1}, code)
    assert s.call("agent", url, "POST", {"runNumber": 1})["runNumber"] == 2
    assert s.call("student", cl + "/practice")["data"][0]["startedAt"] is None
    assert s.call("classmate", work)["answeredCount"] == 1
    assert s.call("student", work + "/start", "POST")["runNumber"] == 2
    fresh = s.call("student", work)
    assert not fresh["responses"] and not fresh["feedback"] and not fresh["drafts"]
    assert first["id"] not in str(fresh)
    s.call("student", work + "/responses", "POST", body, 409)
    s.call("student", work + "/responses", "POST", submission(q), 409)
    s.call("student", work + "/drafts/" + q, "PUT", {"version": 0, "answer": "2"}, 409)
    s.call("teacher", review, "PUT", {"override": 0}, 404)
    history = s.call("teacher", url)["data"]
    assert len(history) == 1 and history[0]["runNumber"] == 1
    old = history[0]["responses"][0]
    assert old["answer"] == "3" and old["points"] == 1 and old["feedback"] == "well_done"
    assert old["responseId"] == first["id"]
    s.call("student", work + "/responses", "POST", {**submission(q, "4"), "runNumber": 2}, 201)
    s.call("teacher", url, "POST", {"runNumber": 1}, 409)
    assert s.call("student", work)["correctCount"] == 0
    grid = s.call("teacher", path + "/grid")
    assert grid["averagePercent"] == 50
    assert next(r for r in grid["rows"] if r["learnerId"] == learner)["answers"][q]["answer"] == "4"
    assert s.call("teacher", url)["data"] == history
    data = finish(s, prepare(s, learner, "export_student"))
    assert first["id"] in str(data["restarts"])
    finish(s, prepare(s, learner))
    assert not s.sql("SELECT count(*) FROM assignment_restart")
    assert s.call("classmate", work)["correctCount"] == 1


def test_restart_with_only_a_draft(s, course):
    _, learner, q = course
    path, work, _ = make(s, course)
    url = path + "/learners/" + learner + "/restarts"
    s.call("student", work + "/drafts/" + q, "PUT", {"answer": "2.", "version": 0})
    s.call("teacher", url, "POST", {"runNumber": 1})
    assert s.call("teacher", url)["data"][0]["drafts"][0]["answer"] == "2."
    assert not s.call("student", work)["drafts"]
    s.call("student", work + "/drafts/" + q, "PUT", {"runNumber": 2, "answer": "5", "version": 0})
    assert s.call("student", work)["drafts"][0]["answer"] == "5"


def test_auto_enrollment_ends_on_close_and_respects_removal(s, course):
    cl, learner, _ = course
    make(s, course, autoEnroll=True, status=422)
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    closed, _, _ = make(s, course, wholeClass=True, autoEnroll=True, closesAt=past)
    off, _, t = make(s, course, wholeClass=True, autoEnroll=True)
    s.call("agent", off, "PATCH", {"version": t["version"], "autoEnroll": False})
    cancel, _, t = make(s, course, wholeClass=True, autoEnroll=True)
    s.call("teacher", cancel, "PATCH", {"version": t["version"], "status": "cancelled"})
    current, _, t = make(s, course, wholeClass=True)
    s.call("teacher", current, "PATCH", {"version": t["version"], "autoEnroll": True})
    kid = join(s, cl)
    for path in (closed, off, cancel):
        assert kid not in s.call("teacher", path)["learnerIds"]
    assert kid in s.call("teacher", current)["learnerIds"]
    path = "/admin" + cl + "/learners/" + learner
    s.call("teacher", current + "/learners/" + learner, "DELETE")
    s.call("admin", path, "DELETE", status=204)
    s.call("admin", path, "PUT", status=204)
    assert learner not in s.call("teacher", current)["learnerIds"]


def test_extension_after_close_keeps_quiz_timer(s, course):
    _cl, learner, q = course
    now = datetime.now(UTC).replace(microsecond=0)
    past = (now - timedelta(hours=1)).isoformat()
    later = now + timedelta(days=1)
    path, work, _ = make(s, course, wholeClass=True, closesAt=past, dueAt=past, timeLimitMinutes=10)
    url = path + "/learners/" + learner
    s.call("student", work + "/start", "POST", status=409)
    s.call("teacher", url, "PATCH", {"dueAt": later.isoformat(), "closesAt": later.isoformat()})
    row = s.call("student", work + "/start", "POST")
    assert datetime.fromisoformat(row["closesAt"]) == later
    assert datetime.fromisoformat(row["deadline"]) - datetime.fromisoformat(
        row["startedAt"]
    ) == timedelta(minutes=10)
    s.call("classmate", work + "/start", "POST", status=409)
    s.call("teacher", url, "PATCH", {"dueAt": None, "closesAt": None})
    s.call("student", work + "/responses", "POST", submission(q), 409)


def test_removed_grade_and_released_marks(s, course):
    from tests.test_corrections import export

    cl, learner, q = course
    path, work, _ = make(s, course, wholeClass=True, mode="assessment", scoreRelease="manual")
    url = path + "/learners/" + learner
    for actor in ("student", "classmate"):
        s.call(actor, work + "/responses", "POST", submission(q), 201)
    s.call("teacher", path + "/release-scores", "POST")
    s.call("teacher", url, "DELETE")
    assert export(s, cl, path)[1] == {"classmate": "1"}
    s.call("teacher", path + "/follow-up", learnerId=learner, status=404)
    s.call("agent", url, "PUT")
    assert export(s, cl, path)[1] == {"classmate": "1", "student": "1"}
    s.call("agent", url + "/restarts", "POST", {"runNumber": 1})
    s.call("student", work + "/responses", "POST", {**submission(q, "5"), "runNumber": 2}, 201)
    assert not s.call("teacher", path + "/grid")["scoresReleased"]
    assert s.call("student", work)["correctCount"] is None
    assert s.call("classmate", work)["correctCount"] == 1
    s.call("teacher", path + "/release-scores", "POST")
    assert export(s, cl, path)[1] == {"classmate": "1", "student": "0"}


def test_restricted_agent_never_receives_prior_answers(s, course):
    _, learner, q = course
    path, work, _ = make(s, course)
    s.call("student", work + "/responses", "POST", submission(q, "2.50"), 201)
    s.sql(
        "UPDATE organization SET agent_ids_only=true WHERE id=$1::uuid",
        s.call("teacher", "/me")["schoolId"],
    )
    url = path + "/learners/" + learner
    assert s.call("agent", url + "/restarts", "POST", {"runNumber": 1}) == {"runNumber": 2}
    s.call("agent", url + "/restarts", status=403)
    assert s.call("agent", url, "DELETE") == {"assigned": False}
    assert s.call("agent", url, "PUT") == {"assigned": True}


def test_added_after_credit_and_after_mark_release(s, course):
    from tests.test_corrections import preview

    _cl, _, q = course
    path, work, _ = make(s, course, scoreRelease="manual")
    fix, body, _ = preview(s, path, q, action="credit", rubric=None)
    s.call("teacher", fix, "POST", body)
    s.call("teacher", path + "/release-scores", "POST")
    other = person(s, "classmate")
    url = path + "/learners/" + other
    s.call("teacher", url + "/restarts", status=404)
    s.call("agent", url, "PUT")
    assert s.call("classmate", work)["answeredCount"] == 1
    assert s.call("classmate", work)["correctCount"] is None
    assert s.call("student", work)["correctCount"] == 1
    s.call("agent", path + "/release-scores", "POST")
    assert s.call("classmate", work)["correctCount"] == 1


def test_overlong_extra_time_gets_an_actionable_error(s, course):
    cl, _, _ = course
    path, _, _ = make(s, course, timeLimitMinutes=1440)
    other = person(s, "classmate")
    s.call(
        "teacher",
        cl + "/learners/" + other + "/accommodations",
        "PUT",
        {"extraMinutes": 0, "extraPercent": 150, "allowPaste": False},
    )
    s.call("teacher", path + "/learners/" + other, "PUT", status=422)
    assert other not in s.call("teacher", path)["learnerIds"]
