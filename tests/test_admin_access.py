import json
import os
import subprocess

import pytest

from tests.test_delivery import course, make, submission  # noqa: F401
from tests.test_directory import PASS, delegate

pytestmark = pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="school service")


def test_admin_successor(s, tmp_path):
    delegate(s)
    root = "/admin/administrators"
    s.call("admin", "/admin/school", "PATCH", {"schoolCode": "leaf"})
    me = s.call("admin", "/me")["personId"]
    s.call("admin", root + "/" + me, "DELETE", status=409)
    body = {"displayName": "Kit Sky", "username": "kit"}
    s.call("helper", root, "POST", body, 403)
    invite = s.call("admin", root, "POST", body, 201)
    s.call("admin", root + "/" + me, "DELETE", status=409)
    new = invite["id"]
    assert invite["activationCode"] not in str(s.call("admin", root))
    auth = {"activationCode": invite["activationCode"], "password": PASS}
    s.tokens["kit"] = s.call(None, "/auth/activate", "POST", auth)["token"]
    s.call(None, "/auth/activate", "POST", auth, 401)
    assert s.call("kit", "/me")["role"] == "admin"
    s.call("other_admin", root + "/" + new, "DELETE", status=404)
    s.call("helper", root + "/" + new, "DELETE", status=403)
    s.call("kit", root + "/" + me, "DELETE", status=204)
    s.call("admin", "/me", status=401)
    s.call("helper", "/me", status=401)
    s.call("kit", root + "/" + new, "DELETE", status=409)
    assert len(s.call("kit", root)["data"]) == 1
    recovery = tmp_path / "reset.json"
    account = {"schoolCode": "leaf", "username": "kit", "password": PASS + "-changed"}
    recovery.write_text(json.dumps(account))
    recovery.chmod(0o600)
    subprocess.run(
        ["npm", "run", "setup", "--", "recover"],
        cwd="school-ts",
        env={**os.environ, "DATABASE_URL": s.url, "OQ_BOOTSTRAP_FILE": str(recovery)},
        check=True,
    )
    s.call("kit", "/me", status=401)
    s.call(None, "/auth/login", "POST", {**account, "password": PASS}, 401)
    assert s.call(None, "/auth/login", "POST", account)["personId"] == new


def test_admin_views_are_read_only_and_audited(s, course):  # noqa: F811
    delegate(s)
    cl, kid, q = course
    path, w, task = make(s, course)
    answer = s.call("student", w + "/responses", "POST", submission(q), 201)
    for actor in ("admin", "helper"):
        assert s.call(actor, path + "/grid")["rows"][0]["answers"][q]["correct"]
        assert s.call(actor, cl + "/assignments")["data"]
        assert s.call(actor, cl + "/learners/progress", learnerId=kid)["data"]
        s.call(actor, path + "/reviews/" + answer["id"], "PUT", {"override": 0}, 403)
        s.call(actor, path + "/release-scores", "POST", {}, 403)
    assert (
        s.sql(
            "SELECT count(*) FROM audit_event WHERE action='response_grid' AND outcome=200 AND assignment_id=$1",
            task["id"],
        )
        == 2
    )
    s.call("other_admin", path + "/grid", status=404)
