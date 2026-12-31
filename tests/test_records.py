"""Destructive operations only inside the fresh school schema from conftest."""

import json
import os
from uuid import UUID, uuid4

import pytest

from tests.test_api import classroom, items, person
from tests.test_delivery import make, submission
from tests.test_directory import delegate
from tests.test_english import CITY, create

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School service")
ROOT = "/admin/records/"
NAME = "Test Riverleaf"
ANSWER = "Riverleaf typed answer"
EXT = "Student-ext-3572"
GOOGLE = "G-user-3572"
DRAFT = "Riverleaf draft"
IDP = "Identity-3572"


def prepare(s, target, action="delete_student", who="admin", status=200):
    return s.call(who, ROOT + "prepare", "POST", {"targetId": target, "action": action}, status)


def finish(s, job, who="admin", status=200, word=None):
    action = job["action"]
    return s.call(
        who,
        ROOT + action,
        "POST",
        {
            "targetId": job["targetId"],
            "confirmation": job["confirmation"],
            "confirm": word or ("EXPORT" if action == "export_student" else "DELETE"),
        },
        status,
    )


def stored(s):
    tables = s.sql(
        """SELECT array_agg(tablename) FROM pg_tables WHERE schemaname=current_schema()"""
    )
    assert "person" in tables
    return json.dumps({t: s.sql(f'SELECT json_agg(t)::text FROM "{t}" t') for t in tables})


@pytest.fixture
def pupil(s):
    delegate(s)
    uid = person(s, "student")
    cl = classroom(s)
    s.sql(
        "UPDATE person SET display_name=$2,external_id=$3,google_id=$4 WHERE id=$1",
        UUID(uid),
        NAME,
        EXT,
        GOOGLE,
    )
    s.sql(
        "INSERT INTO oidc_identity(school_id,person_id,issuer,subject) SELECT school_id,id,'https://school.invalid',$2 FROM person WHERE id=$1",
        UUID(uid),
        IDP,
    )
    s.sql(
        "INSERT INTO student_accommodation(school_id,learner_id,extra_minutes,extra_percent,allow_paste) SELECT school_id,id,12,0,false FROM person WHERE id=$1",
        UUID(uid),
    )
    card = s.call("teacher", cl + "/learners/" + uid + "/card", "POST", {"mode": "pin"})
    s.connect()
    q, other = [create(s, CITY) for _ in range(2)]
    path, practice, _task = make(s, (cl, uid, q), wholeClass=True, itemIds=[q, other])
    s.call("student", practice + "/drafts/" + other, "PUT", {"answer": DRAFT, "version": 0})
    s.call("student", practice + "/signals", "POST", {"kind": "hidden"}, 200)
    score = s.call("student", practice + "/responses", "POST", submission(q, ANSWER), 201)
    s.call(
        "teacher", path + "/reviews/" + score["id"], "PUT", {"override": 1, "feedback": "well_done"}
    )
    s.call("classmate", practice + "/responses", "POST", submission(q, "Not my answer"), 201)
    s.call("classmate", practice + "/responses", "POST", submission(other, "Paris"), 201)
    return uid, card, path, practice, score["id"]


def test_personal_export_and_purge(s, pupil):
    uid, card, path, practice, response = pupil
    for who in ("teacher", "agent", "student", "classmate"):
        prepare(s, uid, who=who, status=403)
    prepare(s, uid, who="other_admin", status=404)
    prepare(s, person(s, "teacher"), status=404)
    for action in ("export_student", "delete_student"):
        draft = prepare(s, uid, action, "helper")
        assert draft["link"].startswith("/#records=")
        assert "confirmation" not in draft and NAME not in str(draft)
    export = prepare(s, uid, "export_student")
    finish(s, export, "helper", 403)
    data = finish(s, export)
    content = json.dumps(data)
    for value in (NAME, EXT, GOOGLE, IDP, ANSWER, DRAFT, "well_done", "hidden", response):
        assert value in content
    assert data["accommodations"][0]["extra_minutes"] == 12 and data["cards"]
    assert data["responses"][0]["points"] == 1
    for key in ("secret_hash", "code_hash", "salt", "digest", "Not my answer", card["joinCode"]):
        assert key not in content
    finish(s, export, status=409)
    job = prepare(s, uid)
    finish(s, job, "helper", 403)
    finish(s, job, "teacher", 403)
    finish(s, {**job, "targetId": person(s, "classmate")}, status=409)
    finish(s, {**job, "confirmation": str(uuid4())}, status=409)
    finish(s, job, status=422, word="YES")
    assert s.call("student", practice)["answeredCount"] == 1
    assert finish(s, job)["deleted"]
    finish(s, job, status=409)
    s.call("student", "/me", status=401)
    grid = s.call("teacher", path + "/grid")
    assert len(grid["rows"]) == 1 and grid["averagePercent"] == 50
    assert s.call("classmate", practice)["answeredCount"] == 2
    assert (
        s.sql(
            "SELECT count(*) FROM audit_event WHERE action='delete_student' AND outcome=200 AND resource_id IS NULL"
        )
        == 1
    )
    raw = stored(s)
    for value in (NAME, EXT, GOOGLE, IDP, ANSWER, DRAFT, response, uid, card["joinCode"]):
        assert value not in raw


def test_delete_work_in_only_one_class(s, pupil):
    uid, _card, path, _practice, response = pupil
    cl = classroom(s)
    second = classroom(s, "teacher2")
    s.call("admin", "/admin" + second + "/learners/" + uid, "PUT", status=204)
    q = items(s, itemType="MultipleChoice")[0]["id"]
    task = s.call(
        "teacher2",
        second + "/assignments",
        "POST",
        {"title": "Still here", "learnerIds": [uid], "itemIds": [q]},
        201,
        "other",
    )
    separate = second + "/practice/" + task["id"]
    key = s.call("teacher2", "/items/" + q)["rubric"]
    s.call("student", separate + "/responses", "POST", submission(q, key), 201)
    target = cl.split("/")[-1]
    job = prepare(s, target, "delete_class_work")
    finish(s, job, "helper", 403)
    make(s, (cl, uid, q))
    finish(s, job, status=409)
    job = prepare(s, target, "delete_class_work")
    assert finish(s, job)["deleted"]
    assert not s.call("teacher", cl + "/assignments")["data"]
    assert len(s.call("teacher", cl + "/learners")["data"]) == 2
    assert s.call("student", separate)["answeredCount"] == 1
    raw = stored(s)
    for value in (ANSWER, DRAFT, response, "Not my answer", path.split("/")[-1]):
        assert value not in raw
    assert NAME in raw and EXT in raw
    assert (
        s.sql(
            "SELECT count(*) FROM audit_event WHERE action='delete_class_work' AND outcome=200 AND resource_id IS NULL"
        )
        == 1
    )


def test_personal_follow_up_identity_and_expiry(s, pupil):
    uid, card, path, _practice, response = pupil
    cl = classroom(s)
    q = items(s, itemType="MultipleChoice")[0]["id"]
    _, _, child = make(s, (cl, uid, q))
    s.sql(
        "UPDATE assessment_form SET follow_up_for=$1,follow_up_learner=$2 WHERE id=$3",
        UUID(path.split("/")[-1]),
        UUID(uid),
        UUID(child["id"]),
    )
    s.sql(
        "INSERT INTO lti_identity SELECT school_id,'fake'::bytea,'School-subject-3572',id FROM person WHERE id=$1",
        UUID(uid),
    )
    s.sql(
        "INSERT INTO lti_handoff(code_hash,registration,proof_hash,person_id,assignment_id,subject,resource_id) VALUES('fake','fake','fake',$1,$2,'School-subject-3572','example')",
        UUID(uid),
        UUID(child["id"]),
    )
    auth = {"joinCode": card["joinCode"], "pin": card["pin"]}
    s.tokens["reader"] = s.call(None, "/auth/join", "POST", auth)["token"]
    s.sql("UPDATE organization SET agent_ids_only=true")
    plan = prepare(s, uid, who="helper")
    assert set(plan) == {"link", "targetId", "action"}
    review = prepare(s, uid)
    assert review["removedAssignments"] == 1 and review["backupDays"] is None
    s.sql("UPDATE record_confirmation SET valid_until=now()-interval '1 minute'")
    finish(s, review, status=409)
    assert s.call("reader", "/me")["personId"] == uid
    s.call("admin", "/admin/people/" + uid, "PATCH", {"active": False})
    data = finish(s, prepare(s, uid, "export_student"))
    assert data["lti"][0]["subject"] == "School-subject-3572"
    finish(s, prepare(s, uid))
    s.call(None, "/auth/join", "POST", auth, 401)
    s.call("reader", "/me", status=401)
    raw = stored(s)
    for token in (uid, child["id"], response, "School-subject-3572", card["joinCode"]):
        assert token not in raw
