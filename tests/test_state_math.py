import os

import pytest

from tests.test_api import classroom, person
from tests.test_directory import delegate
from tests.test_english import CITY, create, deliver, submission

NUMBER = {
    **CITY,
    "subject": "Mathematics",
    "config": {"unit": "", "forms": ["integer"]},
    "rubric": "5",
    "stem": "What is two plus three?",
}


def test_progress_counts_missing_standards(s):
    s.connect()
    cl = classroom(s)
    q = create(s, NUMBER)
    path, w = deliver(s, [q])
    s.call("student", w + "/responses", "POST", submission(q, "5"), 201)
    for route in ["/progress", "/learners/progress"]:
        report = s.call("agent", cl + route, assignmentId=path.split("/")[-1])
        assert report["data"] == [] and report["unalignedAnswers"] == 1
        assert s.call("agent", cl + route, until="2000-01-01T00:00:00Z")["unalignedAnswers"] == 0
    assert (
        s.call("teacher", cl + "/learners/progress", learnerId=person(s, "classmate"))[
            "unalignedAnswers"
        ]
        == 0
    )
    if os.getenv("OQ_TYPESCRIPT") == "1":
        assert s.call("teacher", path + "/grid")["unalignedAnswers"] == 1
        s.sql("UPDATE organization SET agent_ids_only=true")
        assert s.call("agent", cl + "/progress")["unalignedAnswers"] == 1


@pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="school edition")
def test_choose_state_and_assign_to_math_standard(s):
    delegate(s)
    s.connect()
    url = "/admin/math-standards"
    for who in ("student", "agent", "teacher"):
        s.call(who, url, "PUT", {"state": "TX"}, 403)
    s.call("admin", url, "PUT", {"state": "XX"}, 422)
    states = s.call("admin", url)["data"]
    assert len(states) == 51 and all(row["count"] > 50 for row in states)
    for who in ["helper", "admin"]:
        receipt = s.call(who, url, "PUT", {"state": "TX"})
        assert receipt["state"] == "TX" and receipt["count"] > 100
    assert s.call("admin", url)["selected"] == "TX"
    assert s.call("other_admin", url)["selected"] is None
    row = s.call("teacher", "/standards", jurisdiction="Texas", code="111.6.b.8.B")["data"][0]
    assert row["subject"] == "Mathematics" and "Learning Commons" in row["attribution"]
    assert "creativecommons.org" in row["license"] and row["statement"]
    q = create(s, {**NUMBER, "release": row["release"], "standardIds": [row["id"]]})
    _, w = deliver(s, [q])
    s.call("student", w + "/responses", "POST", submission(q, "5"), 201)
    s.call("admin", url, "PUT", {"state": "NY"})
    report = s.call("agent", classroom(s) + "/progress")
    assert report["unalignedAnswers"] == 0 and report["data"][0]["standardId"] == row["id"]


@pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="school edition")
def test_every_math_framework_installs(s):
    url = "/admin/math-standards"
    catalog = s.call("admin", url)
    for row in catalog["data"]:
        state = row["state"]
        installed = s.call("admin", url, "PUT", {"state": state})
        assert installed["count"] == row["count"]
        assert row["attribution"] and row["license"]
        assert (
            s.sql(
                """SELECT count(*) FROM competency_definition d JOIN competency_framework f
            ON d.framework_id=f.id AND d.release=f.release WHERE d.release=$1 AND f.jurisdiction=$2
            AND f.subject='Mathematics' AND d.statement<>'' AND d.attribution<>'' AND d.license<>''""",
                catalog["release"],
                row["name"],
            )
            == row["count"]
        ), state
