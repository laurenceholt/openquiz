"""English item creation, delivery and grading on an isolated school."""

import os
from uuid import uuid4

import pytest

from openquizme.scoring import score
from tests.test_api import classroom, person
from tests.test_delivery import submission

CITY = {
    "subject": "English",
    "grade": "5",
    "stem": "Name the capital of France.",
    "itemType": "ShortAnswer",
    "config": {"input": "text"},
    "rubric": ["Paris", "City of Paris"],
}


def create(s, cmd, who="agent"):
    return s.call(who, "/questions", "POST", cmd, 201, str(uuid4()))["itemId"]


def deliver(s, ids, **policy):
    cl = classroom(s)
    learner = person(s, "student")
    task = s.call(
        "agent",
        cl + "/assignments",
        "POST",
        {"title": "English", "learnerIds": [learner], "itemIds": ids, **policy},
        201,
        str(uuid4()),
    )
    return cl + "/assignments/" + task["id"], cl + "/practice/" + task["id"]


def test_table_subject_in_teacher_and_student_delivery(s):
    s.connect()
    table = {
        "kind": "table",
        "caption": "Open 24/7",
        "headers": ["9/11", "1939/40"],
        "rows": [["24/7", r"\(\frac{1}{2}\)"]],
    }
    ids = [
        create(s, {**CITY, "widgets": [table], "subject": subject})
        for subject in ("Social Studies", "Algebra 1")
    ]
    _, practice = deliver(s, ids)
    items = s.call("student", practice)["items"]
    for item in items:
        assert not {"source_tables", "authoring", "rubric"}.intersection(item)
        teacher = s.call("teacher", "/items/" + item["id"])
        assert "source_tables" not in teacher
        assert teacher["layout"] == item["layout"]
        count = str(item["layout"]).count("mfrac")
        assert count == (1 if item["id"] == ids[0] else 5)


def test_delivery_distinguishes_dates_from_marked_fractions(s):
    s.connect()
    stem = r"After 9/11 staff worked 24/7. Read \(\frac{1}{2}\)."
    q = create(s, {**CITY, "stem": stem})
    _, practice = deliver(s, [q])
    item = s.call("student", practice)["items"][0]
    assert item["subject"] == "English"
    paragraph = item["layout"]["body"][0]
    assert paragraph[2] == "After 9/11 staff worked 24/7. Read "
    assert paragraph[3][0] == "math"


@pytest.mark.parametrize(
    "expected,answer,options,ok",
    [
        ('It\'s "here"', "  IT’S   “HERE” ", {}, True),
        ("Paris", "paris", {}, True),
        ("café", "CAFE", {}, False),
        ("café", "Cafe", {"exactAccents": False}, True),
        ("café", "Cafe\u0301", {}, True),
        ("Paris", "Paros", {}, False),
    ],
)
def test_text_scores_match_service(s, expected, answer, options, ok):
    s.connect()
    cfg = {"input": "text", **options}
    q = create(s, {**CITY, "config": cfg, "rubric": [expected]})
    path, practice = deliver(s, [q])
    result = s.call("student", practice + "/responses", "POST", submission(q, answer), 201)
    assert result["correct"] is ok
    assert score("ShortAnswer", cfg, [expected], answer) is ok
    assert s.call("teacher", path + "/grid")["rows"][0]["answers"][q]["answer"] == answer


def test_text_answer_private_and_override(s):
    s.connect()
    q = create(s, CITY, "teacher")
    path, practice = deliver(s, [q])
    for view in (
        s.call("student", practice),
        s.call("student", classroom(s) + "/practice"),
        s.call("agent", "/questions/preview", "POST", CITY),
    ):
        assert "Paris" not in str(view) and "rubric" not in str(view)
    for bad in ([], ["Paris"], "   "):
        s.call("student", practice + "/responses", "POST", submission(q, bad), 422)
    raw = " CITY   of pAris "
    mark = s.call("student", practice + "/responses", "POST", submission(q, raw), 201)
    assert mark["correct"] and mark["attemptNumber"] == 1
    assert s.call("student", practice)["responses"][0]["answer"] == raw
    s.call("teacher", path + "/reviews/" + mark["id"], "PUT", {"override": 0})
    assert not s.call("student", practice)["correctCount"]
    for bad in ([], ["   "], "Paris", ["Paris", ""]):
        s.call("teacher", "/questions", "POST", {**CITY, "rubric": bad}, 422, str(uuid4()))


WRITING = {
    "subject": "English",
    "grade": "5",
    "stem": "Explain the character's choice using evidence.",
    "itemType": "WrittenResponse",
    "config": {"maxPoints": 4},
    "rubric": "Two points for the claim and two for evidence.",
}


school = pytest.mark.skipif(os.environ.get("OQ_TYPESCRIPT") != "1", reason="School service")


@school
def test_teacher_marks_mixed_quiz_and_releases(s):
    from tests.test_authoring import ALIGNED
    from tests.test_corrections import export

    s.connect()
    first, second = [create(s, ALIGNED) for _ in range(2)]
    last = create(s, WRITING)
    path, practice = deliver(s, [first, second, last], mode="assessment")
    cl = classroom(s)
    essay = "I think the character made a good choice.\n" + "The chapter provides evidence. " * 35
    assert WRITING["rubric"] not in str(s.call("student", practice))
    s.call("student", practice + "/drafts/" + last, "PUT", {"answer": essay, "version": 0})
    assert s.call("student", practice)["drafts"][0]["answer"] == essay
    for q in (first, second):
        s.call("student", practice + "/responses", "POST", submission(q, ["z"]), 201)
    for bad in (" ", ["hello"]):
        s.call("student", practice + "/responses", "POST", submission(last, bad), 422)
    body = submission(last, essay)
    saved = s.call("student", practice + "/responses", "POST", body, 201)
    assert saved["correct"] is None
    view = s.call("student", practice)
    assert view["waitingForTeacher"] and view["pointsEarned"] is None and view["answeredCount"] == 3
    assert view["responses"][-1]["answer"] == essay
    grid = s.call("teacher", path + "/grid")
    assert grid["averagePercent"] is None and grid["rows"][0]["pointsEarned"] is None
    cell = grid["rows"][0]["answers"][last]
    assert cell["points"] is None and cell["correct"] is None and cell["maxPoints"] == 4
    assert export(s, cl, path) == ("6", {})
    reports = s.call("teacher", cl + "/progress", assignmentId=path.split("/")[-1])["data"]
    assert sum(r["attempts"] for r in reports) == 2 and sum(r["correct"] for r in reports) == 2
    assert (
        s.call("teacher", path + "/follow-up", learnerId=person(s, "student"))["status"]
        == "incomplete"
    )
    s.call("teacher", path + "/release-scores", "POST", None, 409)
    review = path + "/reviews/" + saved["id"]
    s.call("agent", review, "PUT", {"points": 3}, 403)
    s.call("student", review, "PUT", {"points": 3}, 403)
    s.call("teacher2", review, "PUT", {"points": 3}, 404)
    for bad in ({"points": 5}, {"points": -1}, {"override": 1}, {}):
        s.call("teacher", review, "PUT", bad, 422)
    correct = s.call("teacher", review, "PUT", {"points": 3, "feedback": "well_done"})
    assert correct["points"] == 3
    assert s.call("student", practice)["pointsEarned"] is None
    assert s.call("student", practice + "/responses", "POST", body)["correct"] is None
    assert export(s, cl, path) == ("6", {})
    grid = s.call("teacher", path + "/grid")
    assert grid["averagePercent"] == pytest.approx(100 * 5 / 6, abs=0.01)
    assert grid["rows"][0]["pointsEarned"] == 5
    s.call("teacher", path + "/release-scores", "POST")
    view = s.call("student", practice)
    assert (
        not view["waitingForTeacher"] and view["pointsEarned"] == 5 and view["pointsPossible"] == 6
    )
    assert view["responses"][-1]["points"] == 3 and view["feedback"][last] == "well_done"
    assert export(s, cl, path) == ("6", {"student": "5"})
    assert WRITING["rubric"] not in str(view)


@school
def test_late_written_submission_and_revised_mark_need_fresh_release(s):
    from tests.test_corrections import export
    from tests.test_delivery import make

    s.connect()
    q = create(s, WRITING)
    cl = classroom(s)
    path, practice, _ = make(s, (cl, person(s, "student"), q), wholeClass=True)

    def submit(who):
        item = s.call(who, practice + "/responses", "POST", submission(q, "My answer"), 201)
        return path + "/reviews/" + item["id"]

    first = submit("student")
    s.call("teacher", first, "PUT", {"points": 4})
    s.call("teacher", path + "/release-scores", "POST")
    assert s.call("classmate", practice)["pointsEarned"] is None
    second = submit("classmate")
    assert s.call("teacher", path + "/grid")["averagePercent"] == 100
    assert not s.call("teacher", path)["scoresReleased"]
    s.call("teacher", second, "PUT", {"points": 0})
    assert s.call("teacher", path + "/grid")["averagePercent"] == 50
    assert s.call("classmate", practice)["pointsEarned"] is None
    assert export(s, cl, path) == ("4", {"student": "4"})
    s.call("teacher", path + "/release-scores", "POST")
    assert export(s, cl, path) == ("4", {"student": "4", "classmate": "0"})
    s.call("teacher", second, "PUT", {"points": 2})
    assert s.call("classmate", practice)["pointsEarned"] is None
    assert s.call("student", practice)["pointsEarned"] == 4
    s.call("teacher", path + "/release-scores", "POST")
    assert s.call("classmate", practice)["pointsEarned"] == 2


PASSAGE = {
    "title": "After the storm",
    "text": "\n\n".join(
        ["Mountain streams sometimes overflow and families shelter together overnight nearby."]
        * 120
    ),
}


def test_passages_scoped_to_school_shared_once_and_shuffled_in_groups(s):
    s.connect()
    assert len(PASSAGE["text"].split()) == 1200 and len(PASSAGE["text"]) > 8192
    saved = s.call("agent", "/passages", "POST", PASSAGE, 201, "story")
    assert s.call("agent", "/passages", "POST", PASSAGE, 201, "story") == saved
    s.call("agent", "/passages", "POST", {**PASSAGE, "title": "New"}, 409, "story")
    s.call("student", "/passages", "POST", PASSAGE, 403, "student")
    s.call("teacher", "/passages", "POST", {**PASSAGE, "text": "  "}, 422, "empty")
    ref = saved["id"]
    url = "/passages/" + ref
    assert s.call("teacher", url) == {**PASSAGE, "id": ref}
    s.call("student", url, status=403)
    s.call("other_teacher", url, status=404)
    linked = {**CITY, "passageId": ref}
    s.call("other_teacher", "/questions", "POST", linked, 404, "foreign")
    s.call("other_teacher", "/questions/preview", "POST", linked, 404)
    assert s.call("agent", "/questions/preview", "POST", linked)["passageId"] == ref
    first = create(s, linked)
    route = "/questions/" + first
    assert s.call("teacher", route)["definition"]["passageId"] == ref
    clone = s.call("teacher", route + "/duplicate", "POST", None, 201, "duplicate")["itemId"]
    assert s.call("agent", "/items/" + clone)["passageId"] == ref
    group = [first, clone] + [create(s, linked) for _ in range(3)]
    other = s.call(
        "teacher",
        "/passages",
        "POST",
        {"title": "Short text", "text": "The storm ended."},
        201,
        "other",
    )["id"]
    pair = [create(s, {**CITY, "passageId": other}) for _ in range(2)]
    legacy = create(s, {**CITY, "stem": "First we went to Paris. Where did we go?"})
    ids = [group[0], pair[0], group[1], legacy, *group[2:], pair[1]]
    _path, practice = deliver(s, ids, shuffleItems=True)
    s.call("classmate", practice, status=404)
    data = s.call("student", practice)
    assert data["passages"] == {
        ref: PASSAGE,
        other: {"title": "Short text", "text": "The storm ended."},
    }
    assert "passages" not in str(s.call("student", classroom(s) + "/practice"))
    assert "rubric" not in str(data)
    ordered = [item["id"] for item in data["items"]]
    for batch in (group, pair):
        start = ordered.index(batch[0])
        assert ordered[start : start + len(batch)] == batch
    assert [i["id"] for i in s.call("student", practice)["items"]] == ordered
    assert all(q.get("passageId") == ref for q in data["items"] if q["id"] in group)
    assert all("Mountain streams" not in str(q) for q in data["items"])
    assert next(q for q in data["items"] if q["id"] == legacy)["stem"].startswith("First we went")
    s.call("agent", route + "/revisions", "POST", CITY, 201, "revise")
    assert s.call("student", practice)["passages"] == data["passages"]
