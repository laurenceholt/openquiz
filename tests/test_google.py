"""Synthetic offline Google Classroom snapshots and school directory reconciliation."""

from copy import deepcopy

CLASSROOM = "/admin/imports/google-classroom"


def _person(uid, name):
    return {
        "courseId": "4321",
        "userId": uid,
        "profile": {"id": uid, "name": {"fullName": name}, "emailAddress": "ignored@example.org"},
    }


def _course():
    return {
        "course": {"id": "4321", "name": "Science", "section": "A", "courseState": "ACTIVE"},
        "students": {"students": [_person("111", "Robin Lee")]},
        "teachers": {"teachers": [_person("222", "Taylor Young")]},
    }


def test_google_ambiguous_names_require_human_and_stable_approvals(s):
    s.tokens["helper"] = s.call("admin", "/me/agents", "POST", {"agentName": "Importer"}, 201)[
        "token"
    ]
    old = s.call(
        "helper",
        "/admin/people",
        "POST",
        {"role": "student", "displayName": "Robin Lee", "externalId": "sis-A"},
    )
    original = s.call(
        "helper",
        "/admin/classes",
        "POST",
        {"title": "Science · A", "externalId": "sis-class", "subject": "Science"},
    )
    payload = _course()
    payload["students"]["students"].append(_person("333", "  ROBIN  Lee  "))
    preview = s.call("helper", CLASSROOM, "POST", payload)
    assert preview["duplicateNameCount"] == 1
    assert {i["sourceId"] for i in preview["review"]} == {"4321", "111", "333"}
    assert all(i["candidates"][0]["canLink"] for i in preview["review"])
    assert "ignored@" not in str(preview)
    cmd = {**payload, "previewId": preview["previewId"], "apply": True}
    s.call("admin", CLASSROOM, "POST", cmd, 409)
    choices = [
        {"sourceId": "111", "kind": "person", "action": "link", "existingId": old["id"]},
        {"sourceId": "333", "kind": "person", "action": "create"},
        {"sourceId": "4321", "kind": "class", "action": "link", "existingId": original["id"]},
    ]
    cmd["decisions"] = choices
    s.call("helper", CLASSROOM, "POST", cmd, 403)
    twice = deepcopy(cmd)
    twice["decisions"][1].update(action="link", existingId=old["id"])
    s.call("admin", CLASSROOM, "POST", twice, 409)
    foreign = deepcopy(cmd)
    foreign["decisions"][0]["existingId"] = s.call("other_student", "/me")["personId"]
    s.call("admin", CLASSROOM, "POST", foreign, 409)
    assert not s.call("helper", "/admin/people", googleId="111")["data"]
    report = s.call("admin", CLASSROOM, "POST", cmd)
    assert report["applied"] and report["newPeople"] == 2 and report["newClasses"] == 0
    assert report["newMemberships"] == 3
    s.call("admin", CLASSROOM, "POST", cmd, 409)
    recheck = s.call("helper", CLASSROOM, "POST", payload)
    assert recheck["review"] == [] and recheck["newPeople"] == recheck["newMemberships"] == 0
    assert s.call("helper", "/admin/people", googleId="111")["data"][0]["externalId"] == "sis-A"
    assert s.call("helper", "/admin/people", googleId="333")["data"][0]["externalId"] is None
    section = s.call("admin", "/admin/classes", googleId="4321")["data"][0]
    assert section["id"] == original["id"] and section["subject"] == "Science"
    assert not s.call("other_admin", "/admin/classes", googleId="4321")["data"]
    s.call("admin", f"/admin/classes/{section['id']}/learners/{old['id']}", "DELETE", status=204)
    s.call("admin", CLASSROOM, "POST", payload, 409)


def test_google_rejects_incomplete_snapshots_and_connects_sis_after_review(s):
    payload = _course()
    s.call("teacher", CLASSROOM, "POST", payload, 403)

    def reject(part):
        s.call("admin", CLASSROOM, "POST", {**payload, **part}, 422)

    reject({"students": {**payload["students"], "nextPageToken": "page-two"}})
    reject({"course": {**payload["course"], "courseState": "ARCHIVED"}})
    reject({"teachers": {"teachers": [_person("111", "Taylor Young")]}})
    reject({"teachers": {"teachers": [{**_person("222", "Taylor Young"), "courseId": "another"}]}})
    reject({"students": {"students": [{**_person("111", "Robin Lee"), "userId": "mismatch"}]}})
    first = s.call("admin", CLASSROOM, "POST", payload)
    assert not first["review"]
    assert s.call(
        "admin", CLASSROOM, "POST", {**payload, "apply": True, "previewId": first["previewId"]}
    )["applied"]
    section = s.call("admin", "/admin/classes", googleId="4321")["data"][0]
    assert section["externalId"] is None
    roster = "/admin/imports/oneroster"
    sis = {
        "schoolSourcedId": "north",
        "usersCsv": "sourcedId,givenName,familyName,enabledUser\n1,Robin,Lee,true\n2,Taylor,Young,true",
        "rolesCsv": "sourcedId,userSourcedId,orgSourcedId,role\nr1,1,north,student\nr2,2,north,teacher",
        "classesCsv": "sourcedId,title,schoolSourcedId,subjects\nc1,Science · A,north,Science",
        "enrollmentsCsv": "sourcedId,userSourcedId,classSourcedId,schoolSourcedId,role\ne1,1,c1,north,student\ne2,2,c1,north,teacher",
    }
    preview = s.call("admin", roster, "POST", sis)
    assert len(preview["review"]) == 3
    decisions = [
        {
            "kind": entry["kind"],
            "sourceId": entry["sourceId"],
            "action": "link",
            "existingId": entry["candidates"][0]["id"],
        }
        for entry in preview["review"]
    ]
    result = s.call(
        "admin",
        roster,
        "POST",
        {**sis, "apply": True, "previewId": preview["previewId"], "decisions": decisions},
    )
    assert result["newPeople"] == result["newClasses"] == result["newMemberships"] == 0
    linked = s.call("admin", "/admin/classes", externalId="c1")["data"][0]
    assert (
        linked["googleId"] == "4321"
        and linked["id"] == section["id"]
        and linked["subject"] == "Science"
    )
    assert s.call("admin", CLASSROOM, "POST", payload)["newClasses"] == 0
    assert s.call("admin", roster, "POST", sis)["newClasses"] == 0
