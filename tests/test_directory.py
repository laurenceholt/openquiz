"""Test school isolation, local credentials, delegation, and roster-bound student cards."""

import asyncio
import csv
import io
import os
from uuid import UUID, uuid4

import pytest

from openquizme import db
from openquizme.bootstrap import Bootstrap, bootstrap

PASS = "Synthetic passphrase, local tests only"


def delegate(s):
    grant = s.call("admin", "/me/agents", "POST", {"agentName": "Enrollment helper"}, 201)
    s.tokens["helper"] = grant["token"]
    return grant


def setup(s):
    me = s.call("student", "/me")["personId"]
    section = s.call("teacher", "/classes")["data"][0]["id"]
    return me, section


def test_local_school_and_staff(s):
    async def install():
        pool = await db.pool(s.url)
        try:
            async with pool.acquire() as conn:
                cmd = Bootstrap(
                    school="Maple",
                    schoolCode="Maple",
                    username="Lee",
                    name="Lee Hill",
                    password=PASS,
                )
                uid = await bootstrap(conn, cmd)
                with pytest.raises(ValueError):
                    await bootstrap(conn, cmd)
                return uid
        finally:
            await pool.close()

    school = asyncio.run(install())
    cmd = {"schoolCode": "Maple", "username": "LEE", "password": PASS}
    for invalid in [{**cmd, "password": "a different password"}, {**cmd, "username": "wrong"}]:
        s.call(None, "/auth/login", "POST", invalid, 401)
    session = s.call(None, "/auth/login", "POST", cmd)
    assert session["schoolId"] == str(school) and session["role"] == "admin"
    s.tokens["owner"] = session["token"]
    replacement = {**cmd, "newPassword": "This is a replacement passphrase"}
    grant = s.call("owner", "/me/agents", "POST", {"agentName": "Test delegation"}, 201)
    s.tokens["owner_agent"] = grant["token"]
    s.call(None, "/auth/password", "POST", {**replacement, "password": "Incorrect password"}, 401)
    updated = s.call(None, "/auth/password", "POST", replacement)
    for who in ("owner", "owner_agent"):
        s.call(who, "/me", status=401)
    s.call(None, "/auth/login", "POST", cmd, 401)
    s.tokens["owner"] = updated["token"]
    s.call("owner", "/auth/logout", "POST", status=204)
    s.call("owner", "/classes", status=401)


def test_directory_permissions_and_delegation(s):
    grant = delegate(s)
    assert s.call("helper", "/me")["role"] == "admin"
    for who in ["teacher", "student", "other_teacher"]:
        s.call(who, "/admin/people", status=403)
    s.call("helper", "/me/agents", "POST", {"agentName": "Escalation"}, 403)
    s.call("helper", "/items", status=403)
    person = {"role": "student", "displayName": "Alex", "externalId": "school-id-A"}
    alex = s.call("helper", "/admin/people", "POST", person)
    assert s.call("helper", "/admin/people", "POST", person) == alex
    s.call("helper", "/admin/people", "POST", {**person, "role": "teacher"}, 409)
    alex2 = s.call("helper", "/admin/people", "POST", {**person, "externalId": "school-id-B"})
    assert alex2["id"] != alex["id"]
    cls = {"title": "6A", "subject": "Math", "externalId": "2027-6A"}
    c = s.call("helper", "/admin/classes", "POST", cls)
    assert s.call("helper", "/admin/classes", "POST", cls) == c
    assert s.call("helper", "/admin/classes", externalId="2027-6A")["data"] == [c]
    root = "/admin/classes/" + c["id"]
    prof = s.call("teacher", "/me")["personId"]
    s.call("helper", root + "/teachers/" + prof, "PUT", status=204)
    s.call("helper", root + "/learners/" + alex["id"], "PUT", status=204)
    foreign = s.call("other_student", "/me")["personId"]
    s.call("helper", root + "/learners/" + foreign, "PUT", status=404)
    assert {r["id"] for r in s.call("helper", root + "/roster")["data"]} == {alex["id"], prof}
    assert s.call("teacher", root[6:] + "/learners")["data"] == [
        {"displayName": "Alex", "id": alex["id"]}
    ]
    s.call("helper", "/admin/people/" + alex["id"], "PATCH", {"active": False})
    assert s.call("teacher", root[6:] + "/learners")["data"] == []
    events = s.call("admin", "/admin/activity")["data"]
    assert any(
        e["agentName"] == "Enrollment helper" and e["action"] == "enroll_learner" for e in events
    )
    s.call("admin", "/me/agents/" + grant["id"], "DELETE", status=204)
    s.call("helper", "/admin/people", status=401)


def test_teacher_activation(s):
    delegate(s)
    prof = s.call("teacher", "/me")["personId"]
    s.connect()
    path = "/admin/people/" + prof + "/activation"
    s.call("helper", path, "POST", {"username": "new"}, 403)
    s.call("admin", "/admin/school", "PATCH", {"schoolCode": "maple"})
    invitation = s.call("admin", path, "POST", {"username": "new"})
    for who in ["teacher", "agent"]:
        s.call(who, "/me", status=401)
    activate = {"activationCode": invitation["activationCode"], "password": PASS}
    assert s.call(None, "/auth/activate", "POST", activate)["personId"] == prof
    s.call(None, "/auth/activate", "POST", activate, 401)
    login = {"schoolCode": "maple", "username": "new", "password": PASS}
    s.tokens["staff"] = s.call(None, "/auth/login", "POST", login)["token"]
    assert s.call("staff", "/me")["personId"] == prof
    s.call("admin", path, "POST", {"username": "new"})
    s.call("staff", "/me", status=401)
    s.call(None, "/auth/login", "POST", login, 401)


def test_card_replacement_isolation_and_withdrawal(s):
    learner, section = setup(s)
    other = s.call("teacher2", "/classes")["data"][0]["id"]
    s.call("admin", f"/admin/classes/{other}/learners/{learner}", "PUT", status=204)
    endpoint = f"/classes/{section}/learners/{learner}/card"
    s.connect()
    delegate(s)
    for who, status in [("agent", 403), ("helper", 403), ("teacher2", 404), ("student", 403)]:
        s.call(who, endpoint, "POST", {"mode": "icons"}, status)
    card = s.call("teacher", endpoint, "POST", {"mode": "icons"})
    assert len(card["icons"]) == 4 and card["pin"] is None
    auth = {"joinCode": card["joinCode"].lower(), "icons": card["icons"]}
    login = s.call(None, "/auth/join", "POST", auth)
    assert login["classId"] == section and login["personId"] == learner
    s.tokens["reader"] = login["token"]
    if os.getenv("OQ_TYPESCRIPT") == "1":
        assert {t["id"] for t in s.call("reader", "/classes")["data"]} == {section, other}
        s.call("reader", f"/classes/{other}/practice")
    else:
        assert [t["id"] for t in s.call("reader", "/classes")["data"]] == [section]
        s.call("reader", f"/classes/{other}/practice", status=404)
    new = s.call("teacher", endpoint, "POST", {"mode": "pin"})
    assert len(new["pin"]) == 6 and new["icons"] is None
    s.call("reader", "/me", status=401)
    s.call(None, "/auth/join", "POST", auth, 401)
    auth = {"joinCode": new["joinCode"], "pin": new["pin"]}
    s.tokens["reader"] = s.call(None, "/auth/join", "POST", auth)["token"]
    people = f"/admin/classes/{section}/learners/{learner}"
    s.call("admin", people, "DELETE", status=204)
    if os.getenv("OQ_TYPESCRIPT") == "1":
        assert [c["id"] for c in s.call("reader", "/classes")["data"]] == [other]
        s.call("reader", f"/classes/{section}/practice", status=404)
        s.call("reader", f"/classes/{other}/practice")
        s.call(None, "/auth/join", "POST", auth)
        s.call("admin", f"/admin/classes/{other}/learners/{learner}", "DELETE", status=204)
    s.call("admin", people, "PUT", status=204)
    s.call("reader", "/me", status=401)
    s.call(None, "/auth/join", "POST", auth, 401)


def test_pin_throttle(s):
    learner, section = setup(s)
    card = s.call("admin", f"/classes/{section}/learners/{learner}/card", "POST", {"mode": "pin"})
    auth = {"joinCode": card["joinCode"], "pin": card["pin"]}
    invalid = {**auth, "pin": "222222" if card["pin"] == "111111" else "111111"}
    for _ in range(5):
        s.call(None, "/auth/join", "POST", invalid, 401)
    s.call(None, "/auth/join", "POST", auth, 401)
    s.sql(
        "UPDATE learner_card SET locked_until=now()-interval '1 second' WHERE person_id=$1",
        UUID(learner),
    )
    assert s.call(None, "/auth/join", "POST", auth)["personId"] == learner


def test_oneroster_preview_apply_retry_and_boundaries(s):
    delegate(s)
    path = "/admin/imports/oneroster"
    payload = {
        "schoolSourcedId": "north",
        "usersCsv": "sourcedId,givenName,familyName,enabledUser\nA,Sam,Ng,true\nB,Sam,Ng,true\nC,Ren,Quinn,true",
        "rolesCsv": "sourcedId,userSourcedId,orgSourcedId,role\n1,A,north,student\n2,B,north,student\n3,C,north,teacher",
        "classesCsv": 'sourcedId,title,schoolSourcedId,subjects\n6A,"Math, Grade 6",north,Math',
        "enrollmentsCsv": (
            "sourcedId,userSourcedId,classSourcedId,schoolSourcedId,role\n"
            "1,A,6A,north,student\n2,B,6A,north,student\n3,C,6A,north,teacher"
        ),
    }
    s.call("teacher", path, "POST", payload, 403)
    s.call("helper", path, "POST", {**payload, "schoolSourcedId": "south"}, 422)
    s.call("helper", path, "POST", {**payload, "apply": True}, 409)
    preview = s.call("helper", path, "POST", payload)
    assert (preview["newPeople"], preview["newClasses"], preview["newMemberships"]) == (3, 1, 3)
    assert preview["duplicateNameCount"] == 1
    assert not s.call("helper", "/admin/people", externalId="A")["data"]
    confirmed = {**payload, "previewId": preview["previewId"], "apply": True}
    s.call(
        "helper",
        path,
        "POST",
        {**confirmed, "usersCsv": payload["usersCsv"].replace("Sam", "James")},
        409,
    )
    assert len(preview["review"]) == 2
    s.call("helper", path, "POST", confirmed, 403)
    confirmed["decisions"] = [
        {"kind": "person", "sourceId": i, "action": "create"} for i in ["A", "B"]
    ]
    assert s.call("admin", path, "POST", confirmed)["applied"]
    s.call("helper", path, "POST", confirmed, 409)
    repeat = s.call("helper", path, "POST", payload)
    assert (repeat["newPeople"], repeat["newClasses"], repeat["newMemberships"]) == (0, 0, 0)
    section = next(c for c in s.call("helper", "/classes")["data"] if c["title"] == "Math, Grade 6")
    roster = s.call("helper", f"/admin/classes/{section['id']}/roster")["data"]
    assert {v["externalId"] for v in roster} == {"A", "B", "C"}
    assert not s.call("other_admin", "/admin/people", externalId="A")["data"]
    org = {k: v.replace("north", "south") for k, v in payload.items()}
    s.call("helper", path, "POST", org, 409)
    s.call(
        "helper",
        path,
        "POST",
        {**payload, "rolesCsv": payload["rolesCsv"].replace("student", "teacher")},
        422,
    )


def test_gradebook_extract_release_review_and_withdrawal(s):
    learner, section = setup(s)
    s.connect()
    item = s.call("agent", "/items", itemType="ShortAnswer")["data"][0]["id"]
    path = f"/classes/{section}/assignments"
    task = s.call(
        "agent",
        path,
        "POST",
        {
            "title": "Unit rates, check 1",
            "learnerIds": [learner],
            "itemIds": [item],
            "scoreRelease": "manual",
        },
        201,
        "grading",
    )
    root = path + "/" + task["id"]
    export = root + "/exports/oneroster"
    args = {
        "categorySourcedId": "general",
        "academicSessionSourcedId": "term",
        "fallbackDueDate": "2099-11-01",
    }
    s.call("agent", export, "POST", args, 409)
    s.call("student", export, "POST", args, 403)
    s.call("teacher2", export, "POST", args, 404)
    s.sql(
        "UPDATE organization SET roster_source_id='north' WHERE id=$1",
        UUID(s.call("agent", "/me")["schoolId"]),
    )
    s.sql("UPDATE course_section SET external_id='m6' WHERE id=$1", UUID(section))
    s.call("agent", export, "POST", {**args, "fallbackDueDate": None}, 422)
    s.call("agent", export, "POST", {**args, "categorySourcedId": "=A1"}, 409)
    assert s.call("agent", export, "POST", args)["pending"] == 1
    response = {"submissionId": str(uuid4()), "itemId": item, "answer": "2.5"}
    s.call("student", f"/classes/{section}/practice/{task['id']}/responses", "POST", response, 201)
    assert s.call("agent", export, "POST", args)["exported"] == 0
    s.call("teacher", root + "/release-scores", "POST")
    s.call("agent", export, "POST", args, 409)
    s.sql("UPDATE person SET external_id='A' WHERE id=$1", UUID(learner))
    data = s.call("agent", export, "POST", args)
    assert data["pending"] == 0 and data["exported"] == 1
    (line,) = csv.DictReader(io.StringIO(data["lineItemsCsv"]))
    assert (line["title"], line["schoolSourcedId"], line["resultValueMax"]) == (
        "Unit rates, check 1",
        "north",
        "1",
    )
    (grade,) = csv.DictReader(io.StringIO(data["resultsCsv"]))
    assert grade["lineItemSourcedId"] == line["sourcedId"] == task["id"]
    assert (
        grade["studentSourcedId"] == "A"
        and grade["score"] == "1"
        and grade["scoreStatus"] == "fully graded"
    )
    response_id = str(
        s.sql("SELECT id FROM assessment_item_response WHERE assignment_id=$1", UUID(task["id"]))
    )
    s.call("agent", root + "/reviews/" + response_id, "PUT", {"override": 0})
    updated = s.call("teacher", export, "POST", args)
    (revised,) = csv.DictReader(io.StringIO(updated["resultsCsv"]))
    assert revised["sourcedId"] == grade["sourcedId"] and revised["score"] == "0"
    s.call("admin", f"/admin/classes/{section}/learners/{learner}", "DELETE", status=204)
    assert s.call("agent", export, "POST", args)["exported"] == 0


def test_audit_pagination_filters_delegation_and_school_scope(s):
    delegate(s)
    grant = s.connect()
    learner, section = setup(s)
    teacher = s.call("teacher", "/me")["personId"]
    s.call("agent", f"/classes/{section}/learners")
    s.call("agent", f"/classes/{section}/learners")
    audit = "/admin/activity"
    for who in ["student", "teacher", "agent"]:
        s.call(who, audit, status=403)
    s.call("agent", "/admin/people", status=403)
    filters = {
        "role": "teacher",
        "personId": teacher,
        "delegated": True,
        "agentName": "Demo Coach",
        "action": "learners",
        "classId": section,
        "outcome": 200,
    }
    first = s.call("helper", audit, limit=1, **filters)
    assert first["nextCursor"] and len(first["data"]) == 1
    last = s.call("helper", audit, limit=1, cursor=first["nextCursor"], **filters)
    assert last["nextCursor"] is None and len(last["data"]) == 1
    early, later = first["data"][0], last["data"][0]
    assert early["id"] < later["id"] and early["personId"] == teacher and early["delegated"]
    assert set(early) == {
        "id",
        "personId",
        "role",
        "agentName",
        "delegated",
        "action",
        "classId",
        "requestId",
        "resourceId",
        "outcome",
        "occurredAt",
    }
    assert s.call("admin", audit, requestId=early["requestId"])["data"] == [early]
    assert s.call("other_admin", audit, requestId=early["requestId"])["data"] == []
    assert s.call("admin", audit, start=early["occurredAt"], **filters)["data"] == [early, later]
    assert s.call("admin", audit, until=early["occurredAt"], **filters)["data"] == []
    s.call("admin", audit, start=later["occurredAt"], until=early["occurredAt"], status=422)
    s.call("admin", audit, cursor=-1, status=422)
    denied = s.call("admin", audit, outcome=403, action="list_people", delegated=True)["data"]
    assert len(denied) == 1 and denied[0]["personId"] == teacher
    assert (
        s.call("admin", audit, role="student", action="identity")["data"][0]["personId"] == learner
    )
    approvals = s.call("admin", audit, action="approve_agent", role="teacher")["data"]
    assert (
        len(approvals) == 1 and approvals[0]["resourceId"] is None and grant not in str(approvals)
    )
    assert s.call("admin", audit, action="admin_activity", delegated=True)["data"]
    school_records = s.call("admin", audit)["data"]
    assert not any(r["action"] == "admin_activity" for r in school_records)
    assert all(token not in str(school_records) for token in s.tokens.values())
