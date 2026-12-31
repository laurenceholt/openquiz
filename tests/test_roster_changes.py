import os

import pytest

from tests.test_directory import delegate

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="school service")


def test_import_changes(s):
    delegate(s)
    url = "/admin/imports/oneroster"
    data = {
        "schoolSourcedId": "north",
        "usersCsv": "sourcedId,givenName,familyName,enabledUser\nA,Evan,Hill,true",
        "rolesCsv": "sourcedId,userSourcedId,orgSourcedId,role\n1,A,north,student",
        "classesCsv": "sourcedId,title,schoolSourcedId\n1,Red,north\n2,Blue,north",
        "enrollmentsCsv": "sourcedId,userSourcedId,classSourcedId,schoolSourcedId,role\n1,A,1,north,student",
    }

    def run(d, status=200, who="admin"):
        return s.call(who, url, "POST", d, status)

    def apply(d, **kwargs):
        return run({**d, "apply": True, "previewId": run(d)["previewId"], **kwargs})

    changed = {
        **data,
        "usersCsv": data["usersCsv"]
        .replace("enabledUser", "enabledUser,status,dateLastModified")
        .replace("true", "true,active,2026-10-10T10:00:00Z")
        + "\nB,Al,Lee,true,active,2026-10-10T10:00:00Z\nC,,Lee,true,active,",
        "rolesCsv": data["rolesCsv"] + "\n2,B,north,administrator",
    }
    preview = run(changed)
    assert (
        preview["newPeople"] == 1
        and "users.csv line 4" in str(preview["skipped"])
        and "administrator" in str(preview["skipped"])
    )
    assert apply(changed)["applied"]
    update = {
        **data,
        "usersCsv": data["usersCsv"].replace("Evan", "River"),
        "enrollmentsCsv": data["enrollmentsCsv"].replace("A,1", "A,2"),
    }
    changes = run(update)["changes"]
    assert len(changes) == 2 and all(
        word in str(changes) for word in ("Evan", "River", "Red", "Blue")
    )
    confirmed = {
        **update,
        "apply": True,
        "previewId": run(update)["previewId"],
        "acceptedChanges": [d["id"] for d in changes],
    }
    run(confirmed, 403, "helper")

    def count():
        return s.sql(
            "SELECT count(*) FROM organization_person_role m join person p on p.id=m.person_id WHERE p.external_id='A' AND m.active"
        )

    assert count() == 1
    assert run(confirmed)["applied"] and count() == 1
    assert s.sql("SELECT display_name FROM person WHERE external_id='A'") == "River Hill"
    run(confirmed, 409)
    added = {
        **data,
        "classesCsv": data["classesCsv"] + "\n3,Orange,north",
        "enrollmentsCsv": data["enrollmentsCsv"].replace("A,1", "A,3"),
    }
    assert apply(added)["applied"] and count() == 2
    later = run(added)
    assert later["newMemberships"] == 0
    moves = [c["id"] for c in later["changes"] if c["id"].startswith("move/")]
    assert len(moves) == 1
    assert apply(added, acceptedChanges=moves)["applied"] and count() == 1
    assert all(c["id"] not in moves for c in run(added)["changes"])
    assert s.sql("SELECT display_name FROM person WHERE external_id='A'") == "River Hill"


def test_simple_list(s):
    path = "/admin/imports/oneroster"
    body = {"listCsv": "Name,Class,ID\nAri York,Blue,AA\nBad\nAlex Grey,Blue,\n"}
    view = s.call("admin", path, "POST", body)
    assert view["newMemberships"] == 2 and "line 3" in str(view["skipped"])
    assert s.call("admin", path, "POST", {**body, "apply": True, "previewId": view["previewId"]})[
        "applied"
    ]
    assert s.call("admin", path, "POST", body)["newPeople"] == 0


def test_deferred_move_can_be_declined_for_this_roster_only(s):
    delegate(s)
    path = "/admin/imports/oneroster"

    def roster(section, apply=False, who="admin", status=200, **options):
        data = {"listCsv": f"Name,Class,ID\nAri York,{section},AA"}
        if apply:
            data.update(apply=True, previewId=roster(section)["previewId"])
        return s.call(who, path, "POST", {**data, **options}, status)

    roster("Red", True)
    roster("Blue", True)
    view = roster("Blue")
    assert view["newMemberships"] == 0
    [move] = view["changes"]
    assert "Red" in move["message"] and "Blue" in move["message"]
    ids = [move["id"]]
    roster("Blue", True, "helper", 403, declinedMoves=ids)
    roster("Blue", True, status=422, declinedMoves=ids, acceptedChanges=ids)
    roster("Blue", True, status=422, declinedMoves=["move/missing"])
    roster("Blue", True)
    assert roster("Blue")["changes"] == [move]
    roster("Blue", True, declinedMoves=ids)
    assert roster("Blue")["changes"] == []
    roster("Blue", True, status=409, previewId=view["previewId"])
    assert len(roster("Gold")["changes"]) == 2
