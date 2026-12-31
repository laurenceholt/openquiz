import os
from uuid import uuid4

import pytest

from tests.test_api import classroom, person
from tests.test_delivery import make, submission

pytestmark = pytest.mark.skipif(not os.getenv("OQ_TYPESCRIPT"), reason="School edition")


def test_teacher_writes_comments_per_run_and_student(s):
    s.connect()
    cl, learner, q = (
        classroom(s),
        person(s, "student"),
        s.call("agent", "/items", itemType="ShortAnswer")["data"][0]["id"],
    )
    path, work, _ = make(
        s, (cl, learner, q), mode="assessment", scoreRelease="manual", wholeClass=True
    )
    target = path + "/learners/" + learner + "/comment"
    phrase = "Mira, check <b>units</b> & try again."
    note = {"itemId": q, "text": phrase, "runNumber": 1}
    quiz = {**note, "itemId": None, "text": "Nice job on this quiz."}
    s.call("teacher", target, "PUT", note, 404)
    s.call("student", work + "/responses", "POST", submission(q), 201)
    for who, status in [("agent", 403), ("student", 403), ("teacher2", 404)]:
        s.call(who, target, "PUT", note, status)
    s.call("teacher", target, "PUT", {**note, "itemId": str(uuid4())}, 404)
    s.call("teacher", target, "PUT", {**note, "text": "1" * 501}, 422)
    for value in [note, quiz]:
        s.call("teacher", target, "PUT", value)
    assert phrase not in str(s.call("student", work))
    assert phrase in str(s.call("teacher", path + "/grid"))
    s.sql("UPDATE organization SET agent_ids_only=true")
    assert phrase not in str(s.call("agent", path + "/grid"))
    s.call("teacher", path + "/release-scores", "POST")
    assert s.call("student", work)["comments"] == {q: phrase, "quiz": quiz["text"]}
    assert phrase not in str(s.call("classmate", work))
    s.call("teacher", target, "PUT", {**note, "text": ""})
    assert s.call("student", work)["comments"] == {"quiz": quiz["text"]}
    s.call("teacher", target, "PUT", {**note, "runNumber": 2}, 409)
    s.call("teacher", target.rsplit("/", 1)[0] + "/restarts", "POST", {"runNumber": 1})
    assert quiz["text"] not in str(s.call("teacher", path + "/grid"))
    assert quiz["text"] not in str(s.call("student", work))
    from tests.test_records import finish, prepare

    assert quiz["text"] in str(finish(s, prepare(s, learner, "export_student"))["comments"])
    finish(s, prepare(s, learner))
    assert s.sql("SELECT count(*) FROM teacher_comment") == 0
