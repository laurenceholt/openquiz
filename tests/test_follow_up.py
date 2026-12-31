import asyncio
import base64
import gzip
import json
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from openquizme import db
from openquizme.catalog import import_bank

PRIVATE = db.ROOT / "private-bank/variants.json.gz"


def install(s, path):
    school = s.call("teacher", "/me")["schoolId"]

    async def load():
        pool = await db.pool(s.url)
        try:
            async with pool.acquire() as conn:
                return await import_bank(conn, school, path)
        finally:
            await pool.close()

    return asyncio.run(load())


def example_pack(tmp_path):
    q = json.loads((db.ROOT / "examples/bank.json").read_text())[0]
    graph = json.loads((db.ROOT / "examples/standards.json").read_text())
    extra = next(k for k in graph["standards"] if k != q["standard"])
    items = []
    links = []
    families = [str(uuid4()) for _ in range(4)]
    for n, v, state, kind in [
        (0, 1, "NY", "standard"),
        (0, 2, "NY", "standard"),
        (1, 1, "NY", "standard"),
        (2, 1, "CA", "standard"),
        (2, 2, "CA", "standard"),
        (3, 1, "NY", "group"),
    ]:
        item = str(uuid4())
        stem = f"Example {n}.{v}"
        display = base64.b64encode(gzip.compress(json.dumps({"body": [stem]}).encode())).decode()
        items.append(
            {
                "id": item,
                "family_id": families[n],
                "variant_id": item,
                "state": state,
                "grade": "6",
                "stem": stem,
                "item_type": q["itemType"],
                "config": {**q["config"], "order": list(q["config"]["options"])},
                "rubric": q["rubric"],
                "variant": v,
                "review_status": "human_review_pending",
                "presentation": display,
            }
        )
        for key in [q["standard"]] + ([extra] if n == 0 and v == 1 else []):
            links.append(
                {
                    "catalog_id": item,
                    "release": graph["release"],
                    "standard_id": key,
                    "kind": kind,
                    "source_label": "primary" if key == q["standard"] else "Alias",
                    "primary_alignment": key == q["standard"],
                }
            )
    path = tmp_path / "small.gz"
    data = {
        "competency_framework": [],
        "competency_definition": [],
        "catalog_item": items,
        "catalog_alignment": links,
    }
    path.write_bytes(gzip.compress(json.dumps(data).encode()))
    return path


def test_bank_filter_and_isolation(s, tmp_path):
    path = example_pack(tmp_path)
    assert install(s, path) == 6 and install(s, path) == 0
    s.connect()
    args = {"standard": "alias", "state": "ny", "grade": "6"}
    (q,) = s.call("agent", "/items", **args, variant=1, q="EXAMPLE", itemType="MultipleChoice")[
        "data"
    ]
    assert q["reviewStatus"] == "human_review_pending" and len(q["standardCodes"]) == 2
    index = s.call("teacher", "/catalog", **args)
    assert index["data"][0]["id"] == q["id"] and len(index["standards"]) == 2
    detail = s.call("agent", "/items/" + q["id"])
    assert detail["alignments"][1]["sourceLabel"] == "Alias"
    assert detail["rubric"] == ["a"]
    preview = s.call("teacher", "/catalog/" + q["id"])
    assert "rubric" not in preview and preview["layout"] == detail["layout"]
    assert len(s.call("agent", "/items", source="school")["data"]) == 9
    assert len(s.call("agent", "/items", familyId=q["familyId"])["data"]) == 2
    assert not s.call("other_teacher", "/catalog")["data"]
    for route in ("/catalog/", "/items/"):
        s.call("other_teacher", route + q["id"], status=404)
        s.call("student", route + q["id"], status=403)


@pytest.mark.parametrize(
    "stem,reason",
    [("Example 0.1", "new_family"), ("Example 2.1", "parallel_variant"), ("Example 3.1", None)],
)
def test_practice(s, tmp_path, stem, reason):
    install(s, example_pack(tmp_path))
    agent = s.connect()
    learner = s.call("student", "/me")["personId"]
    cl = "/classes/" + s.call("agent", "/classes")["data"][0]["id"]
    root = cl + "/assignments"
    (item,) = s.call("agent", "/items", q=stem)["data"]
    body = {"title": "Source", "learnerIds": [learner], "itemIds": [item["id"]]}
    src = s.call("teacher", root, "POST", body, 201, "source")
    path = root + "/" + src["id"] + "/follow-up"
    assert s.call("agent", path, learnerId=learner)["status"] == "incomplete"
    s.call("agent", path, learnerId=s.call("classmate", "/me")["personId"], status=404)
    s.call("teacher2", path, learnerId=learner, status=404)
    s.call("student", path, learnerId=learner, status=403)
    p = cl + "/practice/" + src["id"]
    assert s.call("student", p)["items"] == [s.call("agent", "/catalog/" + item["id"])]
    for answer in ["b", "a"]:
        s.call(
            "student",
            p + "/responses",
            "POST",
            {"itemId": item["id"], "answer": [answer], "submissionId": str(uuid4())},
            201,
        )
    plan = s.call("agent", path, learnerId=learner)
    assert plan["missedCount"] == 1
    if not reason:
        assert plan["status"] == "no_match" and not plan["items"]
        return
    (choice,) = plan["items"]
    assert choice["sourceItemId"] == item["id"] and choice["state"] == item["state"]
    assert choice["reason"] == reason and choice["layout"] and "rubric" not in choice
    payload = {**body, "title": "Practice", "followUpFor": src["id"]}
    s.call("agent", root, "POST", payload, 409, "wrong")
    payload["itemIds"] = [choice["id"]]
    s.call("agent", root, "POST", {**payload, "learnerIds": None, "wholeClass": True}, 422, "all")

    def send(key):
        return s.client.post(
            "/api/v1" + root,
            json=payload,
            headers={"Authorization": "Bearer " + s.tokens["agent"], "Idempotency-Key": key},
        )

    with ThreadPoolExecutor(2) as pool:
        pair = list(pool.map(send, ["first", "second"]))
    assert sorted(r.status_code for r in pair) == [201, 409]
    result = next(r for r in pair if r.status_code == 201)
    task = result.json()
    assert task["agentName"] == "Demo Coach" and task["followUpFor"] == src["id"]
    assert send(result.request.headers["Idempotency-Key"]).json() == task
    assert s.call("teacher", path, learnerId=learner)["existingAssignmentId"] == task["id"]
    assert (
        s.call("student", cl + "/practice/" + task["id"])["items"][0]["layout"] == choice["layout"]
    )
    s.call(
        "teacher",
        root + "/" + task["id"],
        "PATCH",
        {"version": task["version"], "status": "cancelled"},
    )
    assert s.call("agent", path, learnerId=learner)["status"] == "cancelled"
    s.call("teacher", "/me/agents/" + agent, "DELETE", status=204)
    s.call("agent", path, learnerId=learner, status=401)


@pytest.mark.skipif(not PRIVATE.is_file(), reason="No optional school bank")
def test_operator_pack(s):
    with gzip.open(PRIVATE) as f:
        expected = len(json.load(f)["catalog_item"])
    assert install(s, PRIVATE) == expected
    s.connect()
    index = s.call("agent", "/catalog")
    assert len(index["data"]) == expected
    assert s.call("agent", "/items", state="NY", grade="6", standard="NY-6.RP.2")["data"]
    assert not s.call("other_teacher", "/items", source="catalog")["data"]
    ids = set()
    cursor = None
    while True:
        batch = s.call(
            "agent", "/items", source="catalog", limit=200, **({"cursor": cursor} if cursor else {})
        )
        ids.update(q["id"] for q in batch["data"])
        cursor = batch["nextCursor"]
        if not cursor:
            break
    assert ids == {q["id"] for q in index["data"]}
