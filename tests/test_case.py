"""CASE identifiers are explicit school approvals, never new skill or evidence nodes."""

from copy import deepcopy

import pytest

NY = "e517ebad-b8d2-5567-a116-93d160d583fd"
CC = "0ba241e7-36d0-59db-be96-4f58c06685fc"
RATE = "523d04e7-47d8-55c7-bc44-792f3e01bfda"
POST = "/standards/case/import"
GET = "/standards/case/crosswalk"
PACKAGE = {
    "CFDocument": {
        "identifier": "district-2026",
        "title": "District mathematics",
        "uri": "urn:example:math",
    },
    "CFItems": [
        {
            "identifier": "M-01",
            "uri": "urn:example:math:01",
            "CFItemType": "Standard",
            "humanCodingScheme": "6.RATE",
            "fullStatement": "Rates",
        },
        {"identifier": "M-02", "uri": "urn:example:math:02", "CFItemType": "Learning Standard"},
        {"identifier": "skill", "uri": "urn:example:math:skill", "CFItemType": "Skill"},
    ],
    "CFAssociations": [
        {
            "identifier": "link",
            "associationType": "exactMatchOf",
            "originNodeURI": {"identifier": "M-01", "uri": "urn:example:math:01"},
            "destinationNodeURI": {"identifier": NY, "uri": "urn:uuid:" + NY},
        }
    ],
}
DATA = {
    "release": "v1.18.0",
    "package": PACKAGE,
    "mappings": [{"itemIdentifier": "M-01", "standardId": NY, "associationIdentifier": "link"}],
}


def test_admin_import_and_teacher_report(s):
    s.connect()
    s.tokens["helper"] = s.call(
        "admin", "/me/agents", "POST", {"agentName": "Import standards"}, 201
    )["token"]
    for who in ("student", "teacher", "agent"):
        s.call(who, POST, "POST", DATA, 403, "denied")
    s.call("student", GET, status=403)
    receipt = s.call("helper", POST, "POST", DATA, key="import")
    assert receipt == {"release": "v1.18.0", "documentIdentifier": "district-2026", "accepted": 1}
    assert s.call("helper", POST, "POST", DATA, key="import") == receipt
    data = s.call("agent", GET, release="v1.18.0", standardId=NY)["data"]
    assert len(data) == 1
    m = data[0]
    assert m["itemIdentifier"] == "M-01" and m["documentIdentifier"] == "district-2026"
    assert m["itemUri"] == "urn:example:math:01" and m["humanCodingScheme"] == "6.RATE"
    assert m["standardId"] == NY and m["associationIdentifier"] == "link"
    assert s.call("admin", GET, itemIdentifier="M-01")["data"] == data
    assert s.call("teacher", GET, documentIdentifier="district-2026")["data"] == data
    for who in ("other_teacher", "other_admin"):
        assert s.call(who, GET)["data"] == []
    # An administrator of a second school can map the same document independently.
    other = {**DATA, "mappings": [{"itemIdentifier": "M-01", "standardId": CC}]}
    s.call("other_admin", POST, "POST", other, key="other")
    assert s.call("other_teacher", GET)["data"][0]["standardId"] == CC
    assert s.call("teacher", GET)["data"] == data
    # Version mismatch is atomic, including preceding records in the same request.
    update = {"itemIdentifier": "M-01", "standardId": CC, "version": m["version"]}
    s.call("admin", POST, "POST", other, 409, "conflict")
    s.call(
        "admin",
        POST,
        "POST",
        {**DATA, "mappings": [update, {"itemIdentifier": "M-02", "standardId": CC, "version": 1}]},
        409,
        "stale",
    )
    assert s.call("agent", GET)["data"] == data
    s.call("admin", POST, "POST", {**DATA, "mappings": [update]}, key="edit")
    after = s.call("agent", GET, standardId=CC)["data"][0]
    assert (
        after["id"] == m["id"] and after["version"] == 2 and after["associationIdentifier"] is None
    )
    assert not s.call("teacher", GET, standardId=NY)["data"]


@pytest.mark.parametrize(
    "reason",
    [
        "skill",
        "wrong-release",
        "component",
        "wrong-association",
        "wrong-relation",
        "labels",
        "duplicate",
    ],
)
def test_reject_unverified_identifiers(s, reason):
    cmd = deepcopy(DATA)
    pair = cmd["mappings"][0]
    if reason == "skill":
        cmd["mappings"] = [{"itemIdentifier": "skill", "standardId": NY}]
    elif reason == "wrong-release":
        cmd["release"] = "future-release"
    elif reason == "component":
        cmd["mappings"] = [{"itemIdentifier": "M-01", "standardId": RATE}]
    elif reason == "wrong-association":
        pair["standardId"] = CC
    elif reason == "wrong-relation":
        cmd["package"]["CFAssociations"][0]["associationType"] = "isChildOf"
    elif reason == "labels":
        cmd["release"] = "variant-labels-v1"
        cmd["mappings"] = [
            {"itemIdentifier": "M-01", "standardId": "00000000-0000-0000-0000-000000000001"}
        ]
    else:
        cmd["mappings"].append(pair)
    s.call("admin", POST, "POST", cmd, 422, "bad")
    assert s.call("teacher", GET)["data"] == []
