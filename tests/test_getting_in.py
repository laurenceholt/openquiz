"""School edition only. All identities are fictional and the database is disposable."""

import os

import pytest

pytestmark = pytest.mark.skipif(
    os.getenv("OQ_TYPESCRIPT") != "1", reason="TypeScript school service"
)


def test_admin_teaches_only_by_membership_and_grants_one_role(s):
    person = s.call("admin", "/me")["personId"]
    section = s.call(
        "admin", "/admin/classes", "POST", {"title": "Elm", "subject": "Math", "externalId": "elm"}
    )["id"]
    other = s.call("teacher", "/classes")["data"][0]["id"]
    student = s.call("student", "/me")["personId"]
    root = "/admin/classes/" + section
    s.call("admin", root + "/learners/" + student, "PUT", status=204)
    member = root + "/teachers/" + person
    s.tokens["manager"] = s.call("admin", "/me/agents", "POST", {"agentName": "Roster"}, 201)[
        "token"
    ]
    s.call("admin", "/items", status=403)
    s.call("admin", member, "PUT", status=204)
    assert person in [p["id"] for p in s.call("admin", "/admin/teachers", classId=section)["data"]]
    s.call("admin", "/items", status=403)
    s.client.headers["X-Open-Quiz-Role"] = "teacher"
    s.call("manager", "/items", status=403)
    assert s.call("admin", "/me")["role"] == "teacher"
    assert [r["id"] for r in s.call("admin", "/classes")["data"]] == [section]
    s.call("admin", "/admin/people", status=403)
    item = s.call("admin", "/items")["data"][0]["id"]
    body = {"title": "Test", "wholeClass": True, "itemIds": [item]}
    s.call("admin", f"/classes/{section}/assignments", "POST", body, 201, "own")
    s.call("admin", f"/classes/{other}/assignments", "POST", body, 404, "other")
    s.tokens["coach"] = s.call("admin", "/me/agents", "POST", {"agentName": "Tutor"}, 201)["token"]
    del s.client.headers["X-Open-Quiz-Role"]
    assert s.call("coach", "/me")["role"] == "teacher"
    s.call("coach", "/admin/people", status=403)
    s.call("coach", f"/classes/{section}/assignments", "POST", body, 201, "practice")
    s.call("manager", member, "DELETE", status=204)
    s.call("coach", f"/classes/{section}/learners", status=404)
    s.call("coach", "/items", status=403)
    s.call("admin", "/admin/people/" + person, "PATCH", {"active": False}, 404)


def test_invite_only_school(s):
    from hashlib import sha256
    from secrets import token_urlsafe

    invite = token_urlsafe(32)
    data = {
        "token": invite,
        "school": "Pine",
        "schoolCode": "pine",
        "name": "Robin",
        "username": "robin",
        "password": "Fictional passphrase one!",
        "title": "Robins",
        "subject": "Math",
    }
    s.call(None, "/auth/signup", "POST", data, 401)
    s.sql(
        "INSERT INTO school_invitation(email,token_hash) VALUES('robin@example.invalid',$1)",
        sha256(invite.encode()).digest(),
    )
    account = s.call(None, "/auth/signup", "POST", data, 201)
    s.tokens["robin"] = account["token"]
    s.call(None, "/auth/signup", "POST", {**data, "schoolCode": "other"}, 401)
    c = s.call("robin", "/classes")["data"][0]["id"]
    names = [f"Child {i}" for i in range(25)]
    path = f"/admin/classes/{c}/students"
    s.call("admin", path, "POST", {"names": names}, 404)
    s.call("robin", path, "POST", {"names": names})
    assert len(s.call("robin", "/admin/people", role="student")["data"]) == 25
    assert len(s.call("robin", "/classes")["data"]) == 1
    s.call("admin", f"/admin/classes/{c}/roster", status=404)
    foreign = s.call("admin", "/classes")["data"][0]["id"]
    s.call("robin", f"/admin/classes/{foreign}/roster", status=404)
    reset = token_urlsafe(32)
    s.sql(
        "UPDATE local_account SET recovery_hash=$1,recovery_until=now()+interval '10 minutes' WHERE verified_email='robin@example.invalid'",
        sha256(reset.encode()).digest(),
    )
    req = {"token": reset, "password": "New fictional passphrase!"}
    s.call(None, "/auth/reset", "POST", req, 204)
    s.call(None, "/auth/reset", "POST", req, 401)
    s.call("robin", "/me", status=401)
    s.call(
        None,
        "/auth/login",
        "POST",
        {"schoolCode": "pine", "username": "robin", "password": req["password"]},
    )
    for i in range(6):
        s.call(
            None,
            "/auth/forgot",
            "POST",
            {"schoolCode": "absent", "username": "robin"},
            204 if i < 5 else 429,
        )


def test_staff_invitations_wait_for_a_person(s):
    from tests.test_directory import PASS, delegate

    delegate(s)
    s.call("admin", "/admin/school", "PATCH", {"schoolCode": "demo-campus"})
    path = "/admin/invitations"
    people = [t["id"] for t in s.call("admin", "/admin/teachers")["data"]]
    assert len(people) == 2
    s.call("helper", path, status=403)
    data = {"personIds": people, "replace": False}
    s.call("helper", path, "POST", data, 403)
    queued = s.call("helper", path + "/request", "POST", {})
    assert queued == {"count": 2, "link": "/#staff-invitations"}
    assert s.sql("SELECT count(*) FROM local_account WHERE activation_hash IS NOT NULL") == 0
    assert s.call("admin", path)["pending"]
    rows = s.call("admin", path, "POST", data)["data"]
    assert not s.call("admin", path)["pending"]
    assert len(rows) == 2
    assert s.sql("SELECT min(activation_until)>now()+interval '6 days' FROM local_account")
    for row in rows:
        s.call(
            None,
            "/auth/activate",
            "POST",
            {"activationCode": row["activationCode"], "password": PASS},
        )
    login = {"schoolCode": "demo-campus", "username": rows[0]["username"], "password": PASS}
    assert s.call("helper", path + "/request", "POST", {})["count"] == 0
    s.call("admin", path, "POST", data, 409)
    s.call(None, "/auth/login", "POST", login)
    s.call("admin", path, "POST", {**data, "replace": True})
    s.call(None, "/auth/login", "POST", login, 401)
    events = s.sql("SELECT json_agg(e)::text FROM audit_event e")
    for r in rows:
        assert r["activationCode"] not in events


def test_whole_school_card_batch_and_privacy(s):
    from datetime import date, timedelta

    section = s.call(
        "admin", "/admin/classes", "POST", {"title": "Elm", "subject": "Math", "externalId": "new"}
    )["id"]
    root = f"/classes/{section}"
    person = s.call("teacher", "/me")["personId"]
    s.call("admin", "/admin" + root + "/teachers/" + person, "PUT", status=204)
    s.call(
        "admin",
        "/admin" + root + "/students",
        "POST",
        {"names": [f"Child {i}" for i in range(30)]},
    )
    s.connect()
    path = root + "/cards"
    payload = {"mode": "pin", "replace": False}
    s.call("agent", path, "POST", payload, 403)
    s.call("teacher2", path, "POST", payload, 404)
    s.call("student", path, status=404)
    reply = s.call("agent", path + "/request", "POST", {})
    assert reply == {"link": "/#cards=" + section, "count": 30}
    assert s.sql("SELECT count(*) FROM learner_card") == 0
    assert s.call("teacher", path)["pending"]
    date_text = (date.today() + timedelta(days=100)).isoformat()
    s.call("admin", "/admin/card-expiry", "PUT", {"date": date_text})
    cards = s.call("teacher", path, "POST", payload)["data"]
    assert len(cards) == 30
    assert not s.call("teacher", path)["pending"]
    assert s.call("agent", path + "/request", "POST", {}) == reply
    s.call("teacher", path, "POST", payload, 409)
    for card in cards:
        assert card["expiresAt"].startswith(date_text)
        login = s.call(
            None, "/auth/join", "POST", {"joinCode": card["joinCode"], "pin": card["pin"]}
        )
        assert login["personId"] == card["learnerId"]
    events = s.sql("SELECT json_agg(e)::text FROM audit_event e")
    for card in cards:
        assert card["joinCode"] not in events
    s.call("agent", path, status=403)
    assert set(s.call("teacher", path)) == {"pending", "existing", "count"}
