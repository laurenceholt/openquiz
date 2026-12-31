import os

import pytest

from tests.test_api import classroom, person
from tests.test_delivery import make, submission
from tests.test_directory import delegate

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="school edition")


def test_history_for_former_students_and_closed_classes(s):
    s.connect()
    delegate(s)
    cl, learner = classroom(s), person(s, "student")
    q = s.call("agent", "/items", itemType="ShortAnswer")["data"][0]["id"]
    path, work, task = make(s, (cl, learner, q))
    s.call("student", work + "/responses", "POST", submission(q), 201)
    roster = "/admin" + cl + "/learners/" + learner
    s.call("admin", roster, "DELETE", status=204)
    (row,) = s.call("teacher", path + "/grid")["rows"]
    assert row["withdrawn"] and row["answers"][q]["correct"]
    assert s.call("agent", cl + "/learners/progress", learnerId=learner)["data"][0]["withdrawn"]
    s.call("student", work, status=404)
    s.call("admin", roster, "PUT", status=204)
    assert not s.call("agent", path + "/grid")["rows"][0]["withdrawn"]
    url = "/admin" + cl + "/archive"
    for role, status in [("teacher", 403), ("agent", 403), ("other_admin", 404)]:
        s.call(role, url, "PUT", {"archived": True}, status)
    s.call("helper", url, "PUT", {"archived": True})
    for role in ["teacher", "student", "admin"]:
        assert task["classId"] not in str(s.call(role, "/classes"))
    assert task["classId"] not in str(s.call("helper", "/admin/classes"))
    assert task["classId"] in str(s.call("admin", "/admin/archived-classes"))
    s.call("student", work, status=404)
    make(s, (cl, learner, q), status=409)
    assert s.call("admin", path + "/grid")["rows"][0]["answers"][q]["correct"]
    assert s.call("agent", cl + "/progress")["data"][0]["firstAttempts"] == 1
    s.call("admin", url, "PUT", {"archived": False})
    assert task["classId"] in str(s.call("student", "/classes"))
    assert s.call("student", work)["correctCount"] == 1


def test_new_year_with_reused_csv_section_name(s):
    path = "/admin/imports/oneroster"

    def year(name, uid):
        body = {"listCsv": f"Name,Class,ID\n{name},Blue,{uid}\n"}
        view = s.call("admin", path, "POST", body)
        assert view["newClasses"] == 1 and not view["changes"]
        assert s.call(
            "admin", path, "POST", {**body, "apply": True, "previewId": view["previewId"]}
        )["applied"]
        return next(c["id"] for c in s.call("admin", "/classes")["data"] if c["title"] == "Blue")

    old = year("Ari York", "AA")
    s.call("admin", "/admin/classes/" + old + "/archive", "PUT", {"archived": True})
    new = year("Bea Smith", "BB")
    assert new != old
    for group, name in [(old, "Ari York"), (new, "Bea Smith")]:
        (row,) = s.call("admin", "/admin/classes/" + group + "/roster")["data"]
        assert row["displayName"] == name
