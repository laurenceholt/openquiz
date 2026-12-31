"""Assignment policy and delivery checks against a real isolated school database."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest


@pytest.fixture
def course(s):
    s.connect()
    cl = "/classes/" + s.call("teacher", "/classes")["data"][0]["id"]
    learner = s.call("student", "/me")["personId"]
    q = s.call("agent", "/items", itemType="ShortAnswer")["data"][0]["id"]
    return cl, learner, q


def make(s, course, *, status=201, **policy):
    cl, learner, q = course
    cmd = {"title": "Practice", "itemIds": [q], "learnerIds": [learner], **policy}
    if cmd.get("wholeClass"):
        del cmd["learnerIds"]
    task = s.call("agent", cl + "/assignments", "POST", cmd, status, str(uuid4()))
    if status != 201:
        return
    return cl + "/assignments/" + task["id"], cl + "/practice/" + task["id"], task


def submission(item, answer="2.5"):
    return {"submissionId": str(uuid4()), "itemId": item, "answer": answer}


def test_assessment_hides_scores_and_review_until_manual_release(s, course):
    cl, learner, q = course
    path, practice, task = make(s, course, mode="assessment", scoreRelease="manual")
    assert task["maxAttempts"] == 1 and not task["scoresReleased"]
    assert s.call("student", practice)["correctCount"] is None
    body = submission(q, "4")
    raw = s.call("student", practice + "/responses", "POST", body, 201)
    assert raw["attemptNumber"] == 1 and raw["correct"] is None
    assert s.call("student", practice + "/responses", "POST", body) == raw
    s.call("student", practice + "/responses", "POST", submission(q), 409)
    review = path + "/reviews/" + raw["id"]
    s.call("student", review, "PUT", {"override": 1}, 403)
    s.call("agent", review, "PUT", {"feedback": "a generated answer"}, 422)
    s.call("agent", review, "PUT", {"override": 2}, 422)
    s.call("agent", review, "PUT", {"feedback": "check_units"}, 403)
    s.call("teacher2", review, "PUT", {"override": 1}, 404)
    s.call("agent", path + "/reviews/" + str(uuid4()), "PUT", {"override": 1}, 404)
    s.call("teacher", review, "PUT", {"feedback": "check_units", "override": 1})
    hidden = s.call("student", practice)
    assert hidden["correctCount"] is None and hidden["responses"][0]["correct"] is None
    assert not hidden["feedback"] and "rubric" not in hidden["items"][0]
    assert s.call("student", cl + "/practice")["data"][0]["correctCount"] is None
    assert s.call("student", practice + "/responses", "POST", body)["correct"] is None
    grid = s.call("agent", path + "/grid")
    (row,) = grid["rows"]
    cell = row["answers"][q]
    assert row["learnerId"] == learner and cell["answer"] == "4"
    assert cell["correct"] and not cell["originalCorrect"] and cell["feedback"] == "check_units"
    assert (
        s.call("agent", cl + "/learners/progress", learnerId=learner)["data"][0]["firstCorrect"]
        == 1
    )
    assert s.call("agent", path + "/follow-up", learnerId=learner)["status"] == "all_correct"
    s.call("student", path + "/release-scores", "POST", None, 403)
    s.call("teacher2", path + "/release-scores", "POST", None, 404)
    for _ in range(2):
        assert s.call("agent", path + "/release-scores", "POST") == {"scoresReleased": True}
    published = s.call("teacher", path)
    assert published["scoresReleased"] and published["version"] == task["version"] + 1
    view = s.call("student", practice)
    assert view["correctCount"] == 1 and view["responses"][0]["correct"]
    assert view["feedback"] == {q: "check_units"}
    replay = s.call("student", practice + "/responses", "POST", body)
    assert replay["correct"] and replay["id"] == raw["id"]
    s.call("agent", review, "PUT", {})
    restored = s.call("student", practice)
    assert restored["correctCount"] == 0 and restored["feedback"] == {q: "check_units"}
    s.call("teacher", review, "PUT", {})
    assert not s.call("student", practice)["feedback"]
    assert s.call("student", practice + "/responses", "POST", body)["correct"] is False


def test_completion_and_shuffle_are_per_learner(s, course):
    cl, _, _ = course
    ids = [i["id"] for i in s.call("teacher", "/items", itemType="MultipleChoice")["data"][:3]]
    path, practice, task = make(
        s, course, mode="assessment", wholeClass=True, itemIds=ids, shuffleItems=True
    )
    assert task["scoreRelease"] == "complete" and task["mode"] == "assessment"
    order = [item["id"] for item in s.call("student", practice)["items"]]
    assert sorted(order) == sorted(ids)
    assert [item["id"] for item in s.call("student", practice)["items"]] == order
    for i, q in enumerate(order):
        assert s.call("student", practice)["correctCount"] is None
        answer = s.call("teacher", "/items/" + q)["rubric"]
        saved = s.call("student", practice + "/responses", "POST", submission(q, answer), 201)
        if i < len(ids) - 1:
            assert saved["correct"] is None
    done = s.call("student", practice)
    assert done["correctCount"] == 3 and all(r["correct"] for r in done["responses"])
    assert s.call("classmate", practice)["correctCount"] is None
    assert s.call("classmate", cl + "/practice")["data"][0]["answeredCount"] == 0
    assert s.call("teacher", path + "/grid")["itemIds"] == ids


def test_practice_retries_count_first_answer(s, course):
    _, _, q = course
    path, practice, task = make(s, course, maxAttempts=2)
    assert task["mode"] == "practice" and task["scoreRelease"] == "immediate"
    assert not s.call("student", practice + "/responses", "POST", submission(q, "6"), 201)[
        "correct"
    ]
    assert s.call("student", practice + "/responses", "POST", submission(q), 201)["correct"]
    s.call("student", practice + "/responses", "POST", submission(q), 409)
    assert s.call("student", practice)["correctCount"] == 0
    assert s.call("teacher", path + "/grid")["rows"][0]["answers"][q]["answer"] == "6"


def test_drafts_conflict_and_disappear_on_final_answer(s, course):
    _, _, q = course
    path, practice, _ = make(s, course, wholeClass=True)
    draft = practice + "/drafts/" + q
    body = {"answer": "2.", "version": 0}
    s.call("teacher", draft, "PUT", body, 403)
    s.call("student", practice + "/drafts/" + str(uuid4()), "PUT", body, 404)
    s.call("student", draft, "PUT", {**body, "version": 1}, 409)
    assert s.call("student", draft, "PUT", body) == {"itemId": q, "answer": "2.", "version": 1}
    assert not s.call("classmate", practice)["drafts"]
    assert all(not r["answers"] for r in s.call("agent", path + "/grid")["rows"])
    s.call("student", draft, "PUT", body, 409)
    latest = s.call("student", draft, "PUT", {"version": 1, "answer": "2.50"})
    assert latest["version"] == 2 and s.call("student", practice)["drafts"] == [latest]
    s.call("student", practice + "/responses", "POST", submission(q, "1/0"), 422)
    assert s.call("student", practice)["drafts"] == [latest]
    s.call("student", practice + "/responses", "POST", submission(q), 201)
    assert not s.call("student", practice)["drafts"]
    s.call("student", draft, "PUT", body, 404)


def test_timer_pause_and_paste_exceptions(s, course):
    _, learner, q = course
    path, practice, task = make(s, course, timeLimitMinutes=1, wholeClass=True)
    adjust = path + "/learners/" + learner
    s.call("student", practice, status=409)
    s.call("student", practice + "/responses", "POST", submission(q), 409)
    first = s.call("student", practice + "/start", "POST")
    assert first["deadline"] and first["startedAt"]
    assert s.call("student", practice + "/start", "POST")["deadline"] == first["deadline"]
    assert s.call("student", practice)["blockPaste"]
    s.call("student", adjust, "PATCH", {"allowPaste": True}, 403)
    s.call("agent", adjust, "PATCH", {"paused": True, "allowPaste": True})
    s.call("student", practice, status=409)
    s.call("student", practice + "/start", "POST", None, 409)
    s.call("student", practice + "/drafts/" + q, "PUT", {"answer": "1", "version": 0}, 409)
    s.call("student", practice + "/signals", "POST", {"kind": "hidden"}, 409)
    s.call("student", practice + "/responses", "POST", submission(q), 409)
    s.call("classmate", practice + "/start", "POST")
    assert s.call("classmate", practice)["blockPaste"]
    s.call("agent", adjust, "PATCH", {"paused": False})
    s.sql(
        """UPDATE assessment_registration SET opened_at=clock_timestamp()-interval '2 minutes'
          WHERE assignment_id=$1 AND learner_id=$2""",
        task["id"],
        learner,
    )
    s.call("student", practice + "/start", "POST", None, 409)
    s.call("student", practice + "/responses", "POST", submission(q), 409)
    s.call("agent", adjust, "PATCH", {"extraMinutes": 10})
    resumed = s.call("student", practice)
    assert resumed["extraMinutes"] == 10 and not resumed["blockPaste"]
    s.call("student", practice + "/responses", "POST", submission(q), 201)


def test_time_windows_and_invalid_policies(s, course):
    _, _, q = course
    future = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    past = (datetime.now(UTC) - timedelta(days=2)).isoformat()
    for bad in [
        {"opensAt": future, "closesAt": past},
        {"mode": "assessment", "scoreRelease": "immediate"},
        {"mode": "assessment", "maxAttempts": 2},
        {"maxAttempts": 0},
        {"timeLimitMinutes": 0},
    ]:
        make(s, course, status=422, **bad)
    for window in [{"opensAt": future}, {"closesAt": past}]:
        path, practice, _ = make(s, course, timeLimitMinutes=15, **window)
        s.call("student", practice + "/start", "POST", None, 409)
        s.call("student", practice, status=409)
        s.call("student", practice + "/responses", "POST", submission(q), 409)
        assert s.call("teacher", path + "/grid")["rows"][0]["startedAt"] is None


def test_signals_and_authority(s, course):
    _, learner, _ = course
    path, practice, _ = make(s, course)
    for who, status in [
        ("teacher2", 404),
        ("student", 403),
        ("other_teacher", 404),
        ("classmate", 403),
    ]:
        s.call(who, path + "/grid", status=status)
    s.call("agent", practice + "/signals", "POST", {"kind": "hidden"}, 403)
    s.call("classmate", practice + "/signals", "POST", {"kind": "hidden"}, 404)
    for bad in [
        {"kind": "cheating"},
        {"kind": "hidden", "url": "rejected"},
        {"kind": "paste_blocked", "clipboard": "ignored"},
    ]:
        s.call("student", practice + "/signals", "POST", bad, 422)
    for kind in ["hidden", "returned", "paste_blocked", "fullscreen_exit"]:
        assert s.call("student", practice + "/signals", "POST", {"kind": kind}) == {
            "accepted": True
        }
    grid = s.call("agent", path + "/grid")
    (row,) = grid["rows"]
    assert row["learnerId"] == learner and not row["answers"]
    assert row["departures"] == 1 and row["blockedPastes"] == 1
    assert s.call("student", practice)["answeredCount"] == 0
    grant = s.call("agent", "/me")["credentialId"]
    s.call("teacher", "/me/agents/" + grant, "DELETE", status=204)
    s.call("agent", path + "/grid", status=401)


def test_last_attempt_cannot_race_across_devices(s, course):
    _, _, q = course
    path, practice, _ = make(s, course, mode="assessment")

    def send(v):
        return s.client.post(
            "/api/v1" + practice + "/responses",
            json=submission(q, v),
            headers={"Authorization": "Bearer " + s.tokens["student"]},
        )

    with ThreadPoolExecutor(2) as pool:
        pair = list(pool.map(send, ["2.5", "3"]))
    assert sorted(r.status_code for r in pair) == [201, 409]
    (row,) = s.call("agent", path + "/grid")["rows"]
    assert len(row["answers"]) == 1


def test_change_access_window(s, course):
    future = (datetime.now(UTC) + timedelta(days=5)).isoformat()
    past = (datetime.now(UTC) - timedelta(days=5)).isoformat()
    path, practice, task = make(s, course, closesAt=past)
    s.call("student", practice, status=409)
    s.call("agent", path, "PATCH", {"version": task["version"], "opensAt": future}, 422)
    edit = s.call("agent", path, "PATCH", {"version": task["version"], "closesAt": None})
    assert edit["closesAt"] is None
    assert s.call("student", practice)["id"] == task["id"]
    s.call("teacher", path, "PATCH", {"version": task["version"], "closesAt": past}, 409)


@pytest.mark.parametrize("enabled", [True, False])
def test_read_aloud_control_reaches_student(s, course, enabled):
    policy = {} if enabled else {"readAloud": False}
    path, practice, task = make(s, course, **policy)
    assert task["readAloud"] is enabled
    assert s.call("teacher", path)["readAloud"] is enabled
    assert s.call("student", practice)["readAloud"] is enabled
    assert s.call("student", course[0] + "/practice")["data"][0]["readAloud"] is enabled


def test_last_question_first_and_timeout_preserves_submitted_work(s, course):
    from tests.test_api import items

    _, _, last = course
    ids = [row["id"] for row in items(s) if row["id"] != last][:2] + [last]
    assert len(ids) == 3
    path, work, task = make(s, course, itemIds=ids, mode="assessment", timeLimitMinutes=1)
    s.call("student", work + "/start", "POST")
    s.call("student", work + "/responses", "POST", submission(last), 201)
    s.sql(
        "UPDATE assessment_registration SET opened_at=now()-interval '5 minutes' WHERE assignment_id=$1",
        task["id"],
    )
    s.call("student", work + "/responses", "POST", submission(ids[0]), 409)
    assert list(s.call("teacher", path + "/grid")["rows"][0]["answers"]) == [last]
