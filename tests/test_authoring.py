import asyncio
import json
from uuid import uuid4

import pytest

from openquizme import db
from openquizme.components import load_components

NY = "e517ebad-b8d2-5567-a116-93d160d583fd"
CC = "0ba241e7-36d0-59db-be96-4f58c06685fc"
RATE = "523d04e7-47d8-55c7-bc44-792f3e01bfda"
CHOICE = {
    "subject": "Mathematics",
    "grade": "6",
    "stem": r"Find \(\frac{1}{2}\) of 4.",
    "itemType": "MultipleChoice",
    "config": {"options": {"z": "2", "a": "3"}, "min": 1, "max": 1},
    "rubric": ["z"],
    "widgets": [{"kind": "table", "headers": ["Minutes", "Miles"], "rows": [["1", "5"]]}],
}
ALIGNED = {
    **CHOICE,
    "release": "v1.18.0",
    "standardIds": [NY],
    "componentIds": [RATE],
    "stem": "The cyclist travels 5 miles a minute. How many miles in two minutes?",
    "config": {"options": {"z": "10", "a": "5"}, "min": 1, "max": 1},
}


def make(s, cmd=CHOICE, key="item"):
    return s.call("agent", "/questions", "POST", cmd, 201, key)


def test_agent_authoring_components_and_overlay(s):
    s.connect()
    matches = s.call("agent", "/components", standardId=NY)["data"]
    assert len(matches) == 3 and all(set(q["standardIds"]) == {CC, NY} for q in matches)
    assert s.call("agent", "/components", q=RATE)["data"][0]["id"] == RATE
    s.call("student", "/components", status=403)
    preview = s.call("agent", "/questions/preview", "POST", CHOICE)
    assert "rubric" not in preview
    assert "mfrac" in json.dumps(preview["layout"]) and "table" in json.dumps(preview["layout"])
    q = make(s, ALIGNED)
    assert q["componentIds"] == [RATE] and q["standardIds"] == [NY, CC]
    assert make(s, ALIGNED) == q
    s.call("agent", "/questions", "POST", CHOICE, 409, "item")
    derived = make(s, {**ALIGNED, "standardIds": []}, "derived")
    assert derived["standardIds"] == [CC, NY]
    assert len(s.call("teacher", "/items", componentId=RATE)["data"]) == 2
    assert not s.call("other_teacher", "/items", componentId=RATE)["data"]
    route = "/questions/" + q["itemId"]
    source = s.call("teacher", route)
    assert source["definition"]["rubric"] == ["z"]
    s.call("teacher2", route + "/revisions", "POST", ALIGNED, 403, "revise")
    s.call("other_teacher", route, status=404)
    s.call("student", route, status=403)
    copy = s.call("teacher2", route + "/duplicate", "POST", None, 201, "copy")
    assert copy["familyId"] == q["familyId"] and copy["questionId"] != q["questionId"]
    assert s.call("teacher2", "/questions/" + copy["itemId"])["copiedFrom"] == q["itemId"]
    before = s.call("agent", "/items/" + q["itemId"])
    after = s.call("teacher2", "/items/" + copy["itemId"])
    assert before["layout"] == after["layout"] and before["rubric"] == after["rubric"]
    s.call("agent", "/questions", "POST", {**ALIGNED, "componentIds": [str(uuid4())]}, 422, "no")
    s.call("agent", "/questions", "POST", {**ALIGNED, "release": "missing"}, 422, "missing")
    s.call("agent", "/questions", "POST", {**ALIGNED, "subject": "Science"}, 422, "mismatch")
    s.call(
        "agent",
        "/questions",
        "POST",
        {**ALIGNED, "standardIds": ["dd4df76e-e13f-567e-9d63-bb3106686876"]},
        422,
        "wrong",
    )


def test_quiz_assignment_is_pinned(s):
    s.connect()
    school = s.call("teacher", "/classes")["data"][0]["id"]
    root = "/classes/" + school
    initial = s.call("agent", "/items")["data"][0]["id"]
    item = make(s)
    assert item["standardIds"] == [] and not item["componentIds"]
    cmd = {"title": "Day one", "itemIds": [item["itemId"], initial]}
    quiz = s.call("agent", "/quizzes", "POST", cmd, 201, "create")
    assert s.call("agent", "/quizzes", "POST", cmd, 201, "create") == quiz
    assert s.call("teacher2", "/quizzes")["data"] == [quiz]
    assert s.call("other_teacher", "/quizzes")["data"] == []
    s.call("other_teacher", "/quizzes", "POST", cmd, 404, "cross")
    s.call("student", "/quizzes", status=403)
    route = "/quizzes/" + quiz["quizId"]
    body = {"title": "Tuesday", "quizRevisionId": quiz["quizRevisionId"], "wholeClass": True}
    task = s.call("agent", root + "/assignments", "POST", body, 201, "give")
    assert task["itemIds"] == cmd["itemIds"] and task["quizRevisionId"] == quiz["quizRevisionId"]
    qroute = "/questions/" + item["itemId"] + "/revisions"
    revised = s.call("agent", qroute, "POST", {**CHOICE, "stem": "Updated"}, 201, "edit-q")
    assert revised["version"] == 2 and revised["questionId"] == item["questionId"]
    assert revised["familyId"] == item["familyId"] and revised["itemId"] != item["itemId"]
    s.call("agent", qroute, "POST", CHOICE, 409, "stale-q")
    assert len(s.call("agent", "/items", familyId=item["familyId"])["data"]) == 1
    assert len(s.call("agent", "/items", familyId=item["familyId"], includePrior=True)["data"]) == 2
    next_cmd = {"title": "Updated", "itemIds": [revised["itemId"]], "version": 1}
    changed = s.call("teacher", route + "/revisions", "POST", next_cmd, 201, "edit-definition")
    assert changed["version"] == 2 and changed["quizId"] == quiz["quizId"]
    s.call("agent", route + "/revisions", "POST", next_cmd, 409, "stale")
    assert s.call("teacher", route) == changed and s.call("agent", route, version=1) == quiz
    assert s.call("agent", "/quizzes")["data"] == [changed]
    play = root + "/practice/" + task["id"]
    issued = s.call("student", play)
    assert [q["id"] for q in issued["items"]] == cmd["itemIds"]
    first = issued["items"][0]
    assert (
        first["stem"] == CHOICE["stem"]
        and first["layout"]
        and first["config"]["order"] == ["z", "a"]
    )
    assert "rubric" not in first
    resp = {"answer": ["z"], "itemId": first["id"], "submissionId": str(uuid4())}
    assert s.call("student", play + "/responses", "POST", resp, 201)["correct"]
    assert s.call("teacher", root + "/progress")["data"] == []


def test_collection(s):
    s.connect()
    item = make(s)
    q = item["itemId"]
    cmd = {"title": "Reusable questions", "itemIds": [q]}
    folder = s.call("agent", "/collections", "POST", cmd, 201, "folder")
    assert s.call("teacher", "/collections")["data"] == [folder]
    route = "/collections/" + folder["id"]
    for actor, status in [("student", 403), ("other_teacher", 404)]:
        s.call(actor, route, status=status)
    assert s.call("agent", "/items", collectionId=folder["id"])["data"][0]["id"] == q
    changes = {**cmd, "version": 1, "itemIds": []}
    s.call("teacher2", route, "PUT", changes, 403, "other")
    updated = s.call("teacher", route, "PUT", changes, key="replace")
    assert updated["itemIds"] == [] and updated["version"] == 2
    s.call("teacher", route, "PUT", changes, 409, "stale")


@pytest.mark.parametrize(
    "changes",
    [
        {"rubric": ["invalid"]},
        {"itemType": "ShortAnswer"},
        {"config": {**CHOICE["config"], "order": ["a", "a"]}},
        {"standardIds": [NY]},
        {"componentIds": [RATE], "release": "variant-labels-v1"},
        {"stem": "bad\u0000stem"},
    ],
)
def test_validation(s, changes):
    s.call("teacher", "/questions", "POST", {**CHOICE, **changes}, 422, "bad")


@pytest.mark.skipif(
    not all(
        (db.ROOT / f"private-bank/{name}").is_file()
        for name in ("components.json", "variants.json.gz")
    ),
    reason="Optional LC projection",
)
def test_installed_graph(s):
    from openquizme.catalog import import_bank

    async def prepare():
        pool = await db.pool(s.url)
        try:
            async with pool.acquire() as conn:
                school = await conn.fetchval("SELECT id FROM organization WHERE name='Demo North'")
                await import_bank(conn, school, db.ROOT / "private-bank/variants.json.gz")
                return await load_components(conn, db.ROOT / "private-bank/components.json")
        finally:
            await pool.close()

    projection = json.loads((db.ROOT / "private-bank/components.json").read_bytes())["components"]
    assert asyncio.run(prepare()) == (
        len(projection),
        sum(len(node["supports"]) for node in projection),
    )
    assert s.sql("SELECT count(distinct standard_id) FROM component_support") == len(
        {std for node in projection for std in node["supports"]}
    )
    s.connect()
    catalog = s.call("teacher", "/items", state="CA", grade="6")["data"][0]
    q = make(s)
    cmd = {"title": "Mixed", "itemIds": [q["itemId"], catalog["id"]]}
    assert s.call("agent", "/quizzes", "POST", cmd, 201, "mixed")["itemIds"] == cmd["itemIds"]


PLAIN = {
    **ALIGNED,
    "widgets": [],
    "rights": "School licensed",
    "sourceReference": "source number 7",
}


@pytest.mark.parametrize(
    "changes",
    [
        {},
        {
            "itemType": "MultipleResponse",
            "config": {"options": {"c": "5", "b": "2", "a": "1"}, "min": 2, "max": 2},
            "rubric": ["c", "b"],
        },
        {
            "itemType": "Matching",
            "config": {
                "targets": {"one": "1", "two": "2"},
                "options": {"a": "I", "b": "II"},
                "reuse": False,
                "capacityPerTarget": 1,
            },
            "rubric": {"one": "a", "two": "b"},
        },
        {
            "itemType": "Matching",
            "config": {
                "targets": {"one": "1", "two": "2"},
                "options": {"a": "I", "b": "II"},
                "reuse": True,
                "capacityPerTarget": 1,
            },
            "rubric": {"one": "a", "two": "a"},
        },
        {
            "itemType": "ShortAnswer",
            "config": {"input": "number", "forms": ["integer"], "unit": ""},
            "rubric": "10",
        },
    ],
)
def test_qti_roundtrip(s, changes):
    s.connect()
    item = make(s, {**PLAIN, **changes, "stem": "Solve the problem where a < b & b < c."})
    route = "/questions/" + item["itemId"]
    qti = s.call("agent", route + "/qti")
    assert qti["xml"].startswith("<qti-assessment-item") and "&amp;" in qti["xml"]
    s.call("student", route + "/qti", status=403)
    s.call("other_teacher", route + "/qti", status=404)
    other = s.call("agent", "/questions/import-qti", "POST", qti, 201, "qti")
    assert (
        s.call("agent", "/questions/" + other["itemId"])["definition"]
        == s.call("agent", route)["definition"]
    )
    assert other["standardIds"] == item["standardIds"] == [NY, CC]


def test_reject_lossy_qti(s):
    s.connect()
    original = make(s)
    s.call("agent", "/questions/" + original["itemId"] + "/qti", status=422)
    plain = make(s, PLAIN, "plain")
    payload = s.call("agent", "/questions/" + plain["itemId"] + "/qti")
    before = s.call("agent", "/items")["data"]
    xml = payload["xml"]
    for invalid in (
        "",
        "<foo/>",
        '<!DOCTYPE a [<!ENTITY bad "oops">]>' + xml,
        xml.replace("match_correct", "map_response"),
        xml.replace('shuffle="false"', 'shuffle="true"'),
        xml.replace("<qti-prompt>", '<qti-prompt><img src="anything" />'),
        xml.replace('identifier="z"', 'identifier="a"'),
        xml.replace('max-choices="1"', 'max-choices="no"'),
        xml.replace('max-choices="1"', 'max-choices="2"'),
        xml.replace("</qti-simple-choice>", "</qti-simple-choice>after"),
        xml.replace("qti-simple-choice", "qti-custom-interaction"),
    ):
        s.call("agent", "/questions/import-qti", "POST", {**payload, "xml": invalid}, 422, "no")
    assert s.call("agent", "/items")["data"] == before


def test_json_exchange_is_atomic(s):
    s.connect()
    original = make(s)
    title = "Mixed topics"
    data = {"title": title, "questions": [CHOICE, ALIGNED]}
    bad = {"title": "Invalid", "questions": [CHOICE, {**ALIGNED, "componentIds": [str(uuid4())]}]}
    before = s.call("agent", "/items")["data"]
    s.call("agent", "/collections/import", "POST", bad, 422, "rollback")
    assert s.call("agent", "/items")["data"] == before
    imported = s.call("agent", "/collections/import", "POST", data, 201, "import")
    assert s.call("agent", "/collections/import", "POST", data, 201, "import") == imported
    route = "/collections/" + imported["id"] + "/export"
    s.call("student", route, status=403)
    exported = s.call("agent", route)
    assert len(exported["questions"]) == 2 and exported["title"] == title
    assert any(q["componentIds"] == [RATE] and q["rubric"] == ["z"] for q in exported["questions"])
    assert all(q["widgets"] for q in exported["questions"])
    assert original["itemId"] not in imported["itemIds"]
    pack = s.call(
        "agent",
        "/collections",
        "POST",
        {"title": "demo", "itemIds": [before[0]["id"], before[1]["id"]]},
        201,
        "demo",
    )
    s.call("agent", "/collections/" + pack["id"] + "/export", status=422)


def test_tagged_evidence_requires_explicit_alignment(s):
    s.connect()
    section = s.call("teacher", "/classes")["data"][0]["id"]
    root = "/classes/" + section
    assigned = [
        make(s, ALIGNED),
        make(s, {**ALIGNED, "componentIds": []}, "standard-only"),
        make(s, CHOICE, "untagged"),
    ]
    body = {
        "wholeClass": True,
        "itemIds": [q["itemId"] for q in assigned],
        "title": "Compare evidence",
    }
    task = s.call("agent", root + "/assignments", "POST", body, 201, "assign")
    play = root + "/practice/" + task["id"]
    for q in assigned:
        resp = {"answer": ["z"], "itemId": q["itemId"], "submissionId": str(uuid4())}
        assert s.call("student", play + "/responses", "POST", resp, 201)["correct"]
    actual = s.call("agent", root + "/components/progress", componentId=RATE)["data"]
    assert len(actual) == 1 and actual[0]["firstAttempts"] == actual[0]["firstCorrect"] == 1
    assert actual[0]["componentId"] == RATE and actual[0]["distinctFamilies"] == 1
    s.call("student", root + "/components/progress", status=403)
    s.call("teacher2", root + "/components/progress", status=404)
    s.call(
        "agent",
        "/standards/00000000-0000-0000-0000-000000000001",
        release="variant-labels-v1",
        status=404,
    )


def test_algebra_assignment(s):
    s.connect()
    root = "/classes/" + s.call("agent", "/classes")["data"][0]["id"]
    cmd = {
        "itemType": "ShortAnswer",
        "subject": "Mathematics",
        "stem": r"Write an equation equivalent to \(3x+2=11\).",
        "config": {"input": "algebra", "mode": "equation", "variables": ["x"]},
        "rubric": "3x+2=11",
    }
    q = make(s, cmd)
    task = s.call(
        "agent",
        root + "/assignments",
        "POST",
        {"wholeClass": True, "itemIds": [q["itemId"]], "title": "Equation"},
        201,
        "assign",
    )
    play = root + "/practice/" + task["id"]
    student = s.call("student", play)["items"][0]
    assert "rubric" not in student and student["config"] == cmd["config"]
    response = {"answer": "x=3", "itemId": q["itemId"], "submissionId": str(uuid4())}
    assert s.call("student", play + "/responses", "POST", response, 201)["correct"]
    s.call("agent", "/questions/" + q["itemId"] + "/qti", status=422)


def test_equation_warning_for_authors_only(s):
    from tests.test_english import deliver, submission

    s.connect()
    cmd = {
        "subject": "Mathematics",
        "grade": "7",
        "stem": r"Solve \(2x+4=14\).",
        "itemType": "ShortAnswer",
        "config": {"input": "algebra", "mode": "equation", "variables": ["x"]},
        "rubric": "x=5",
    }
    preview = s.call("agent", "/questions/preview", "POST", cmd)
    receipt = make(s, cmd)
    q = receipt["itemId"]
    _, work = deliver(s, [q])
    assert "warnings" not in s.call("student", work)["items"][0]
    # This is an intentional property of equivalence grading.
    assert s.call("student", work + "/responses", "POST", submission(q, "2x+4=14"), 201)["correct"]
    for result in [receipt, preview, s.call("teacher", "/questions/" + q)]:
        [warning] = result["warnings"]
        assert "copy" in warning.lower() and "number" in warning.lower()
        assert "x=5" not in warning
    numeric = {**cmd, "config": {"forms": ["integer"], "unit": ""}, "rubric": "5"}
    assert not make(s, numeric, "numeric").get("warnings")
    batch = s.call(
        "agent",
        "/collections/import",
        "POST",
        {"title": "Warmup", "questions": [numeric, cmd]},
        201,
        "batch",
    )
    assert len(batch["warnings"]) == 1 and "2" in batch["warnings"][0]
