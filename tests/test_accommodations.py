"""Private student defaults and quiz overrides on the school service."""

import os
from datetime import datetime, timedelta

import pytest

from tests.test_api import classroom, items, person
from tests.test_delivery import make
from tests.test_directory import delegate

pytestmark = pytest.mark.skipif(os.environ.get("OQ_TYPESCRIPT") != "1", reason="School service")
DEFAULT = {"extraPercent": 0, "extraMinutes": 0, "allowPaste": False}
HALF = {**DEFAULT, "extraPercent": 50, "allowPaste": True}


@pytest.fixture
def course(s):
    s.connect()
    cl = classroom(s)
    learner = person(s, "student")
    q = items(s, itemType="ShortAnswer")[0]["id"]
    return (cl, learner, q), cl + "/learners/" + learner + "/accommodations"


def test_three_timers_and_one_override(s, course):
    quiz, url = course
    cl, learner, _ = quiz
    previous, _, _ = make(s, quiz, timeLimitMinutes=20)
    assert s.call("teacher", url) == DEFAULT
    assert s.call("teacher", url, "PUT", HALF) == HALF
    assert s.call("agent", url) == HALF
    assert s.call("teacher", previous + "/learners/" + learner)["extraMinutes"] == 0
    runs = []
    for minutes, extra in [(20, 10), (15, 8), (60, 30)]:
        path, practice, t = make(
            s, quiz, wholeClass=True, timeLimitMinutes=minutes, mode="assessment"
        )
        row = next(r for r in s.call("student", cl + "/practice")["data"] if r["id"] == t["id"])
        assert row["extraMinutes"] == extra and row["blockPaste"] is False
        start = s.call("student", practice + "/start", "POST")
        assert datetime.fromisoformat(start["deadline"]) - datetime.fromisoformat(
            start["startedAt"]
        ) == timedelta(minutes=minutes + extra)
        assert start["extraMinutes"] == extra and not s.call("student", practice)["blockPaste"]
        assert s.call("classmate", practice + "/start", "POST")["extraMinutes"] == 0
        assert s.call("classmate", practice)["blockPaste"]
        runs.append((path + "/learners/" + learner, practice))
    adjust, practice = runs[1]
    assert s.call("teacher", adjust, "PATCH", {"extraMinutes": 12, "allowPaste": False}) == {
        "extraMinutes": 12,
        "allowPaste": False,
        "paused": False,
    }
    changed = s.call("student", practice)
    assert changed["blockPaste"] and changed["extraMinutes"] == 12
    assert datetime.fromisoformat(changed["deadline"]) - datetime.fromisoformat(
        changed["startedAt"]
    ) == timedelta(minutes=27)
    assert s.call("teacher", url) == HALF
    assert [s.call("teacher", a)["extraMinutes"] for a, _ in runs] == [10, 12, 30]
    absolute = {**DEFAULT, "extraMinutes": 7}
    assert s.call("agent", url, "PUT", absolute) == absolute
    path, practice, _ = make(s, quiz, timeLimitMinutes=10)
    assert s.call("student", practice + "/start", "POST")["extraMinutes"] == 7
    assert s.call("teacher", runs[0][0])["extraMinutes"] == 10
    s.call("teacher", url, "PUT", DEFAULT)
    path, practice, _ = make(s, quiz, timeLimitMinutes=10)
    assert s.call("student", practice + "/start", "POST")["extraMinutes"] == 0


def test_scope_and_validation(s, course):
    quiz, url = course
    cl, learner, _ = quiz
    for cmd in (
        {**HALF, "extraMinutes": 5},
        {**HALF, "extraPercent": -1},
        {**DEFAULT, "extraMinutes": 1441},
        {**HALF, "allowPaste": "no"},
    ):
        s.call("teacher", url, "PUT", cmd, 422)
    s.call("teacher", url, "PUT", HALF)
    path, practice, _ = make(s, quiz, wholeClass=True)
    assert not s.call("student", practice)["blockPaste"]
    assert s.call("student", practice)["extraMinutes"] == 0
    adjust = path + "/learners/" + learner
    for role, code in [
        ("student", 403),
        ("classmate", 403),
        ("teacher2", 404),
        ("other_teacher", 404),
    ]:
        s.call(role, url, status=code)
        s.call(role, url, "PUT", DEFAULT, code)
        s.call(role, adjust, status=code)
    assert "extraPercent" not in str(s.call("classmate", practice))
    s.call("teacher", url.replace(learner, person(s, "teacher")), status=404)
    s.sql(
        "UPDATE organization_person_role SET active=false WHERE class_id=$1::uuid AND person_id=$2::uuid",
        cl.split("/")[-1],
        learner,
    )
    s.call("teacher", url, status=404)
    s.call("teacher", adjust, status=404)


def test_follows_active_student_across_classes_and_survives_replay(s, course):
    quiz, url = course
    _, learner, q = quiz
    other = classroom(s, "teacher2")
    path = other + "/learners/" + learner
    s.call("teacher", url, "PUT", HALF)
    s.call("teacher2", path + "/accommodations", status=404)
    s.call("admin", "/admin" + path, "PUT", status=204)
    assert s.call("teacher2", path + "/accommodations") == HALF
    cmd = {
        "title": "In another class",
        "timeLimitMinutes": 12,
        "learnerIds": [learner],
        "itemIds": [q],
    }
    created = s.call("teacher2", other + "/assignments", "POST", cmd, 201, "once")
    s.call("teacher", url, "PUT", DEFAULT)
    assert s.call("teacher2", other + "/assignments", "POST", cmd, 200, "once") == created
    practice = other + "/practice/" + created["id"]
    assert s.call("student", practice + "/start", "POST")["extraMinutes"] == 6
    assert not s.call("student", practice)["blockPaste"]


def test_id_only_agent_cannot_see_or_change_private_settings(s, course):
    quiz, url = course
    _cl, learner, _ = quiz
    delegate(s)
    path, _, _ = make(s, quiz, timeLimitMinutes=30)
    adjust = path + "/learners/" + learner
    s.call("teacher", adjust, "PATCH", {"extraMinutes": 17, "allowPaste": True})
    s.sql(
        "UPDATE organization SET agent_ids_only=true WHERE id=$1::uuid",
        s.call("admin", "/me")["schoolId"],
    )
    row = s.call("agent", path + "/grid")["rows"][0]
    assert "extraMinutes" not in row and "allowPaste" not in row
    assert s.call("agent", adjust, "PATCH", {"paused": True}) == {"paused": True}
    s.call("agent", adjust, "PATCH", {"extraMinutes": 5}, 403)
    s.call("agent", adjust, "PATCH", {"allowPaste": False}, 403)
    assert s.call("teacher", adjust)["extraMinutes"] == 17
    s.call("teacher", url, "PUT", HALF)
    s.call("agent", url, status=403)
    s.call("agent", url, "PUT", DEFAULT, 403)
    s.call("agent", adjust, status=403)
    path, _, _ = make(s, quiz, timeLimitMinutes=20)
    assert s.call("teacher", path + "/grid")["rows"][0]["extraMinutes"] == 10
    assert "extraMinutes" not in str(s.call("agent", path + "/grid"))
    for stream in ("/admin/events/users", "/admin/events/agents"):
        events = s.call("helper", stream)["data"]
        assert all(
            e.get("resourceId") != learner and "accommodation" not in e.get("action", "")
            for e in events
        )
