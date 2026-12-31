"""Exercise the hosted edition's additional event endpoints against a temporary school."""

import os
from uuid import uuid4

import pytest

from tests.test_api import assign, classroom, items, person

pytestmark = pytest.mark.skipif(
    os.getenv("OQ_TYPESCRIPT") != "1", reason="TypeScript school events"
)


def test_activity_separates_authority_and_deduplicates_browser_batches(s):
    s.connect()
    cl = classroom(s)
    student = person(s, "student")
    item = items(s)[0]["id"]
    task = assign(s, "agent", cl, student, [item])["id"]
    event = {"id": str(uuid4()), "action": "answer_selected", "at": "2026-12-27T21:45:04.013Z"}
    body = {"events": [event], "assignmentId": task, "classId": cl.split("/")[-1], "itemId": item}
    for _ in range(2):
        s.call("student", "/me/events", "POST", body, 204)
    for kind in ("hidden", "returned"):
        s.call("student", cl + "/practice/" + task + "/signals", "POST", {"kind": kind})
    s.call("agent", "/me/events", "POST", body, 403)
    s.call("student", "/me/events", "POST", dict(body, itemId=str(uuid4())), 404)
    s.call("student", "/me/events", "POST", dict(body, events=[dict(event, answer="private")]), 422)
    s.call("student", "/me/events", "POST", dict(body, events=[dict(event, action="assign")]), 422)
    s.call("teacher", "/admin/events/users", status=403)
    s.call("student", "/admin/events/agents", status=403)
    s.call("agent", "/classes/bad/learners", status=404)
    logs = s.call("admin", "/admin/events/users", assignmentId=task, personId=student)["data"]
    assert all(e["agentName"] is None for e in logs)
    browser = [e for e in logs if e["source"] == "browser"]
    assert len(browser) == 1 and browser[0]["action"] == "ui.answer_selected"
    assert browser[0]["clientAt"] == event["at"] and browser[0]["itemId"] == item
    assert {e["signalKind"] for e in logs if e["action"] == "session_signal"} == {
        "hidden",
        "returned",
    }
    agent = s.call("admin", "/admin/events/agents")["data"]
    assert all(e["agentName"] == "Demo Coach" and e["source"] == "server" for e in agent)
    assert any(e["action"] == "assign" and e["assignmentId"] == task for e in agent)
    assert any(e["outcome"] == 403 for e in agent) and any(e["outcome"] == 404 for e in agent)
    older = s.call("admin", "/admin/events/agents", limit=1)
    assert older["nextCursor"]
    last = s.call("admin", "/admin/events/agents", before=older["nextCursor"])["data"]
    assert older["data"] + last == agent
    assert "private" not in str(logs + agent)
    assert not s.call("admin", "/admin/events/users", personId=str(uuid4()))["data"]


def test_ids_only_applies_to_existing_teacher_and_administrator_grants(s):
    from tests.test_directory import delegate

    cl = classroom(s)
    uid = person(s, "student")
    org = s.call("admin", "/me")["schoolId"]
    s.connect()
    delegate(s)
    item = items(s, itemType="ShortAnswer")[0]["id"]
    name = "Private test student"
    s.sql("UPDATE person SET display_name=$2 WHERE id=$1::uuid", uid, name)
    assert name in str(s.call("agent", cl + "/learners"))
    assert s.call("teacher", "/me")["agentIdsOnly"] is False
    s.sql("UPDATE organization SET agent_ids_only=true WHERE id=$1::uuid", org)
    assert s.call("agent", "/me")["idsOnly"] is True
    assert s.call("teacher", "/me")["agentIdsOnly"] is True
    assert name in str(s.call("teacher", cl + "/learners"))
    roster = s.call("agent", cl + "/learners")["data"]
    assert {"id": uid} in roster and name not in str(roster)
    assert uid in str(s.call("helper", "/admin/people"))
    assert name not in str(s.call("helper", "/admin/people"))
    assert name not in str(s.call("helper", "/admin" + cl + "/roster"))
    s.call("helper", "/admin/people", externalId=name, status=403)
    task = s.call(
        "agent",
        cl + "/assignments",
        "POST",
        {"title": name, "learnerIds": [uid], "itemIds": [item]},
        201,
        "ids-only",
    )
    assert task["learnerIds"] == [uid] and "title" not in task
    path = cl + "/assignments/" + task["id"]
    response = {"submissionId": str(uuid4()), "itemId": item, "answer": "2.50"}
    s.call("student", cl + "/practice/" + task["id"] + "/responses", "POST", response, 201)
    grid = s.call("agent", path + "/grid")
    assert name not in str(grid) and grid["rows"][0]["learnerId"] == uid
    assert grid["rows"][0]["answers"][item]["correct"]
    assert "answer" not in grid["rows"][0]["answers"][item]
    attempts = s.call("agent", cl + "/attempts", learnerId=uid)["data"]
    assert attempts[0]["correct"] and "answer" not in attempts[0]
    assert name not in str(s.call("helper", "/admin/events/users"))
    s.call("agent", path + "/exports/oneroster", "POST", {}, status=403)
    s.call("agent", "/items/" + item, status=403)
    assert name in str(s.call("teacher", path + "/grid"))
    assert name not in str(s.call("agent", path))
    s.sql("UPDATE organization SET agent_ids_only=false WHERE id=$1::uuid", org)
    assert name in str(s.call("agent", cl + "/learners"))


def test_question_return_confirmation_teacher_scope_and_no_raw_data(s):
    cl = classroom(s)
    uid = person(s, "student")
    org = s.call("admin", "/me")["schoolId"]
    s.connect()
    item = items(s, itemType="ShortAnswer")[0]["id"]
    task = assign(s, "teacher", cl, uid, [item])["id"]
    path = cl + "/learners/" + uid + "/return-activity"
    sid = str(uuid4())
    events = [
        {
            "id": sid if action == "answer_sent" else str(uuid4()),
            "action": action,
            "at": f"2026-12-27T21:45:{sec:02d}.000Z",
        }
        for action, sec in [
            ("tab_hidden", 1),
            ("tab_returned", 20),
            ("answer_started", 23),
            ("answer_sent", 29),
        ]
    ]
    body = {"events": events, "assignmentId": task, "classId": cl.split("/")[-1], "itemId": item}
    s.call("student", "/me/events", "POST", body, 204)
    assert s.call("teacher", path)["matchedCount"] == 0
    s.call("student", path, status=403)
    s.call("teacher", path.replace(uid, str(uuid4())), status=404)
    response = {"submissionId": sid, "itemId": item, "answer": "2.50"}
    s.call("student", cl + "/practice/" + task + "/responses", "POST", response, 201)
    details = s.call("teacher", path)
    assert details["matchedCount"] == details["returnsObserved"] == details["answeredCount"] == 1
    row = details["data"][0]
    assert row["assignmentId"] == task and row["itemId"] == item
    assert row["editMs"] == 3000 and row["submitMs"] == 9000 and row["awayMs"] == 19000
    assert row["editKind"] == "entry" and "answer" not in row
    s.sql("UPDATE organization SET agent_ids_only=true WHERE id=$1::uuid", org)
    assert s.call("agent", path) == details
    assert s.call("teacher", path.replace(uid, person(s, "classmate")))["data"] == []
