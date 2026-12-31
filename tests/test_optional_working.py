"""Optional working is evidence for a teacher, never a second scored answer."""

import os
from uuid import uuid4

import pytest

from tests.test_api import classroom, person
from tests.test_authoring import CHOICE
from tests.test_delivery import make, submission
from tests.test_english import CITY, WRITING, create
from tests.test_finish import NUMBER

STEPS = "I counted three more.\n2 + 3 = 5"


def optional(question):
    return {**question, "config": {**question["config"], "allowWorking": True}}


def test_working_survives_autosave_and_follows_the_exact_response(s):
    s.connect()
    q = create(s, optional(NUMBER))
    cl, student = classroom(s), person(s, "student")
    path, work, _ = make(s, (cl, student, q), maxAttempts=2)
    item = s.call("student", work)["items"][0]
    assert item["config"]["allowWorking"] is True and item["subject"] == "Mathematics"
    draft = work + "/drafts/" + q
    payload = {"answer": "", "version": 0, "working": STEPS}
    saved = s.call("student", draft, "PUT", payload)
    assert saved["working"] == STEPS
    assert saved == s.call("student", work)["drafts"][0]
    assert STEPS.splitlines()[0] not in str(s.call("teacher", path + "/grid"))
    s.call("student", draft, "PUT", {**payload, "working": "other"}, 409)
    body = {**submission(q, "6"), "working": STEPS}
    first = s.call("student", work + "/responses", "POST", body, 201)
    assert first["correct"] is False
    assert s.call("student", work + "/responses", "POST", body) == first
    s.call("student", work + "/responses", "POST", {**body, "working": "changed"}, 409)
    retry = s.call("student", work + "/responses", "POST", submission(q, "5"), 201)
    assert retry["correct"] is True
    result = s.call("student", work)
    assert not result["drafts"]
    assert result["responses"][0]["working"] == STEPS
    assert result["correctCount"] == 0
    for actor in ("teacher", "agent"):
        grid = s.call(actor, path + "/grid")
        cell = grid["rows"][0]["answers"][q]
        assert cell["working"] == STEPS and cell["answer"] == "6"
        assert not cell["waitingForTeacher"] and grid["averagePercent"] == 0
        attempts = s.call(actor, cl + "/attempts", learnerId=student)["data"]
        by_id = {a["id"]: a.get("working") for a in attempts}
        assert by_id[first["id"]] == STEPS
        assert by_id[retry["id"]] is None
    s.call("classmate", work, status=404)
    if os.getenv("OQ_TYPESCRIPT") == "1":
        s.sql("UPDATE organization SET agent_ids_only=true")
        assert STEPS.splitlines()[0] not in str(s.call("agent", path + "/grid"))
        assert STEPS.splitlines()[0] not in str(
            s.call("agent", cl + "/attempts", learnerId=student)
        )
        assert s.call("teacher", path + "/grid")["rows"][0]["answers"][q]["working"] == STEPS


def test_optional_work_never_holds_up_assessment_or_changes_grades(s):
    s.connect()
    q, other, last = [create(s, optional(item)) for item in (CHOICE, CITY, NUMBER)]
    course = classroom(s), person(s, "student"), q
    path, work, _ = make(s, course, mode="assessment", itemIds=[q, other, last])
    for item, answer, extra in [
        (q, ["z"], {"working": "Wrong steps."}),
        (other, "Paris", {}),
        (last, "5", {}),
    ]:
        body = {**submission(item, answer), **extra}
        s.call("student", work + "/responses", "POST", body, 201)
    result = s.call("student", work)
    assert result["correctCount"] == 3
    grid = s.call("teacher", path + "/grid")
    assert grid["averagePercent"] == 100
    assert grid["rows"][0]["answers"][q]["working"] == "Wrong steps."


def test_working_requires_opt_in_and_never_replaces_the_final_answer(s):
    s.connect()
    s.call("agent", "/questions", "POST", optional(WRITING), 422, str(uuid4()))
    q, other = create(s, NUMBER), create(s, optional(NUMBER))
    course = classroom(s), person(s, "student"), q
    _, work, _ = make(s, course, itemIds=[q, other])
    for item, text in [(q, STEPS), (other, "x" * 8193), (other, "a\x00b")]:
        s.call(
            "student",
            work + "/drafts/" + item,
            "PUT",
            {"answer": "5", "version": 0, "working": text},
            422,
        )
        s.call(
            "student", work + "/responses", "POST", {**submission(item, "5"), "working": text}, 422
        )
    s.call("student", work + "/responses", "POST", {**submission(other, ""), "working": STEPS}, 422)
    assert s.call("student", work)["answeredCount"] == 0


@pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School restart history")
def test_working_stays_with_the_old_run_on_restart(s):
    s.connect()
    q, other = create(s, optional(NUMBER)), create(s, optional(CHOICE))
    student = person(s, "student")
    path, work, _ = make(s, (classroom(s), student, q), itemIds=[q, other])
    url = path + "/learners/" + student + "/restarts"
    s.call("student", work + "/responses", "POST", {**submission(q, "5"), "working": STEPS}, 201)
    s.call(
        "student",
        work + "/drafts/" + other,
        "PUT",
        {"answer": [], "version": 0, "working": "Draft only"},
    )
    s.call("teacher", url, "POST", {"runNumber": 1})
    old = s.call("teacher", url)["data"][0]
    assert old["responses"][0]["working"] == STEPS
    assert old["drafts"][0]["working"] == "Draft only"
    current = s.call("student", work)
    assert not current["responses"] and not current["drafts"]
    assert not s.call("teacher", path + "/grid")["rows"][0]["answers"]


def test_working_is_separate_from_multiple_selections_matches_and_algebra(s):
    s.connect()
    tasks = [
        {
            "stem": "Which numbers are even?",
            "itemType": "MultipleResponse",
            "config": {"options": {"a": "2", "b": "3", "c": "6"}, "min": 2, "max": 2},
            "rubric": ["a", "c"],
        },
        {
            "stem": "Match the number to the word.",
            "itemType": "Matching",
            "config": {
                "targets": {"working": "1", "two": "2"},
                "options": {"a": "one", "b": "two"},
                "reuse": False,
                "capacityPerTarget": 1,
            },
            "rubric": {"working": "a", "two": "b"},
        },
        {
            "stem": "Write an equation equivalent to 3x + 2 = 11.",
            "config": {"input": "algebra", "mode": "equation", "variables": ["x"]},
            "rubric": "x=3",
        },
    ]
    questions = [create(s, optional({**NUMBER, **task})) for task in tasks]
    course = classroom(s), person(s, "student"), questions[0]
    path, work, _ = make(s, course, itemIds=questions)
    for item, task in zip(questions, tasks, strict=True):
        body = {**submission(item, task["rubric"]), "working": "My steps"}
        assert s.call("student", work + "/responses", "POST", body, 201)["correct"]
    cells = s.call("teacher", path + "/grid")["rows"][0]["answers"]
    for item, task in zip(questions, tasks, strict=True):
        assert cells[item]["working"] == "My steps"
        assert cells[item]["answer"] == task["rubric"]


@pytest.mark.parametrize("mode", ["practice", "assessment"])
def test_teacher_and_agent_can_enable_steps_for_just_one_assigned_item(s, mode):
    s.connect()
    cl, learner = classroom(s), person(s, "student")
    left, right = create(s, NUMBER), create(s, CITY)
    course = (cl, learner, left)
    _, unchanged, default = make(s, course, mode=mode, itemIds=[left, right])
    assert default["workingItemIds"] == []
    args = {
        "title": "One box",
        "itemIds": [left, right],
        "learnerIds": [learner],
        "mode": mode,
        "workingItemIds": [left],
    }
    for actor in ("teacher", "agent"):
        key = str(uuid4())
        task = s.call(actor, cl + "/assignments", "POST", args, 201, key)
        assert task["workingItemIds"] == [left]
        url = cl + "/assignments/" + task["id"]
        assert s.call(actor, url)["workingItemIds"] == [left]
        assert s.call(actor, cl + "/assignments", "POST", args, 200, key)["id"] == task["id"]
        s.call(actor, cl + "/assignments", "POST", {**args, "workingItemIds": []}, 409, key)
        work = cl + "/practice/" + task["id"]
        items = s.call("student", work)["items"]
        assert [i["config"].get("allowWorking", False) for i in items] == [True, False]
        draft = {"answer": "", "working": STEPS, "version": 0}
        s.call("student", work + "/drafts/" + right, "PUT", draft, 422)
        s.call(
            "student",
            work + "/responses",
            "POST",
            {**submission(right, "Paris"), "working": STEPS},
            422,
        )
        s.call("student", work + "/drafts/" + left, "PUT", draft)
        s.call(
            "student", work + "/responses", "POST", {**submission(left, "5"), "working": STEPS}, 201
        )
        s.call("student", work + "/responses", "POST", submission(right, "Paris"), 201)
        assert s.call("student", work)["correctCount"] == 2
        assert s.call("teacher", url + "/grid")["averagePercent"] == 100
    assert not any(i["config"].get("allowWorking") for i in s.call("student", unchanged)["items"])
    _, later, _ = make(s, course)
    assert not s.call("student", later)["items"][0]["config"].get("allowWorking")


def test_assignment_can_disable_authored_steps_and_rejects_invalid_selections(s):
    s.connect()
    cl, learner = classroom(s), person(s, "student")
    q = create(s, optional(NUMBER))
    course = (cl, learner, q)
    _, work, task = make(s, course, workingItemIds=[])
    assert task["workingItemIds"] == []
    assert not s.call("student", work)["items"][0]["config"].get("allowWorking")
    s.call("student", work + "/responses", "POST", {**submission(q, "5"), "working": STEPS}, 422)
    make(s, course, status=422, workingItemIds=[q, q])
    make(s, course, status=422, workingItemIds=[str(uuid4())])
    written = create(s, WRITING)
    make(s, course, status=422, itemIds=[q, written], workingItemIds=[written])


def test_saved_quiz_work_selection_is_local_to_each_assignment(s):
    s.connect()
    cl, learner = classroom(s), person(s, "student")
    ids = [create(s, CHOICE), create(s, NUMBER)]
    quiz = s.call(
        "agent", "/quizzes", "POST", {"title": "Review", "itemIds": ids}, 201, str(uuid4())
    )
    args = {"title": "Practice", "quizRevisionId": quiz["quizRevisionId"], "learnerIds": [learner]}
    for enabled in ([ids[1]], [], [ids[0]]):
        task = s.call(
            "agent",
            cl + "/assignments",
            "POST",
            {**args, "workingItemIds": enabled},
            201,
            str(uuid4()),
        )
        assert task["workingItemIds"] == enabled
        items = s.call("student", cl + "/practice/" + task["id"])["items"]
        assert [item["id"] for item in items if item["config"].get("allowWorking")] == enabled
