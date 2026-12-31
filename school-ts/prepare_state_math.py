"""Compile the pinned Learning Commons public standards, without question content.

Pass a folder containing nodes.jsonl and relationships.jsonl from SOURCE.
The school server can then load each state offline from one compact JSON file.
"""

import base64
import gzip
import hashlib
import json
import sys
from collections import defaultdict
from pathlib import Path
from uuid import UUID

RELEASE = "v1.18.0"
SOURCE = f"https://cdn.learningcommons.org/knowledge-graph/{RELEASE}/exports/"
HASHES = {
    "nodes": "58165700c6c897d77de8152df2007c1f82dace523fd85ae79f086e282782710d",
    "relationships": "6a2b72cba688e2f2194c638bc425cb07bd5ec6552e86e43558b1afda871c39f4",
}
CODES = dict(
    zip(
        [
            "AL",
            "AK",
            "AZ",
            "AR",
            "CA",
            "CO",
            "CT",
            "DE",
            "DC",
            "FL",
            "GA",
            "HI",
            "ID",
            "IL",
            "IN",
            "IA",
            "KS",
            "KY",
            "LA",
            "ME",
            "MD",
            "MA",
            "MI",
            "MN",
            "MS",
            "MO",
            "MT",
            "NE",
            "NV",
            "NH",
            "NJ",
            "NM",
            "NY",
            "NC",
            "ND",
            "OH",
            "OK",
            "OR",
            "PA",
            "RI",
            "SC",
            "SD",
            "TN",
            "TX",
            "UT",
            "VT",
            "VA",
            "WA",
            "WV",
            "WI",
            "WY",
        ],
        [
            "Alabama",
            "Alaska",
            "Arizona",
            "Arkansas",
            "California",
            "Colorado",
            "Connecticut",
            "Delaware",
            "Washington, D.C.",
            "Florida",
            "Georgia",
            "Hawaii",
            "Idaho",
            "Illinois",
            "Indiana",
            "Iowa",
            "Kansas",
            "Kentucky",
            "Louisiana",
            "Maine",
            "Maryland",
            "Massachusetts",
            "Michigan",
            "Minnesota",
            "Mississippi",
            "Missouri",
            "Montana",
            "Nebraska",
            "Nevada",
            "New Hampshire",
            "New Jersey",
            "New Mexico",
            "New York",
            "North Carolina",
            "North Dakota",
            "Ohio",
            "Oklahoma",
            "Oregon",
            "Pennsylvania",
            "Rhode Island",
            "South Carolina",
            "South Dakota",
            "Tennessee",
            "Texas",
            "Utah",
            "Vermont",
            "Virginia",
            "Washington",
            "West Virginia",
            "Wisconsin",
            "Wyoming",
        ],
        strict=True,
    )
)


def records(folder, name, needle):
    digest = hashlib.sha256()
    with (folder / (name + ".jsonl")).open("rb") as stream:
        for line in stream:
            digest.update(line)
            if needle in line:
                yield json.loads(line)
    if digest.hexdigest() != HASHES[name]:
        raise ValueError("Unexpected release or partial download: " + name)


def compile_states(folder):
    frameworks, items, ids = {}, {}, {}
    children = defaultdict(set)
    for node in records(folder, "nodes", b'"StandardsFramework'):
        p = node["properties"]
        if p.get("academicSubject") != "Mathematics":
            continue
        uid = node["identifier"]
        if "StandardsFramework" in node["labels"]:
            state = p["jurisdiction"]
            if p.get("isCurrent") == "true" and state in CODES.values():
                if state in frameworks:
                    raise ValueError("Multiple current frameworks for " + state)
                frameworks[state] = p
        elif "StandardsFrameworkItem" in node["labels"]:
            items[uid] = p
        else:
            continue
        ids[uid] = uid
        if alias := p.get("caseIdentifierUUID"):
            ids[alias] = uid
    for link in records(folder, "relationships", b'"hasChild"'):
        if link["label"] != "hasChild":
            continue
        parent = ids.get(link["source_identifier"])
        child = ids.get(link["target_identifier"])
        if parent and child:
            children[parent].add(child)
    result = {}
    for code, state in CODES.items():
        frame = frameworks[state]
        seen = set()
        pending = list(children[frame["identifier"]])
        rows = []
        while pending:
            uid = pending.pop()
            if uid in seen:
                continue
            seen.add(uid)
            pending.extend(children[uid])
            p = items[uid]
            # Some original state standards lack a normalized type.
            kind = p.get("normalizedStatementType")
            if kind != "Standard" and not (
                not kind and p.get("statementType") in ("Standard", "Process Standard")
            ):
                continue
            if p["jurisdiction"] != state or not (
                p["license"] and p["description"] and p["attributionStatement"]
            ):
                raise ValueError("Incomplete standard " + uid)
            rows.append(
                [
                    str(UUID(uid)),
                    p.get("statementCode") or "",
                    p["description"],
                    p["attributionStatement"],
                    p["license"],
                ]
            )
        if not rows:
            raise ValueError("Empty state " + state)
        raw = json.dumps(sorted(rows), separators=(",", ":"), ensure_ascii=False).encode()
        result[code] = {
            "id": str(UUID(frame["identifier"])),
            "title": frame["name"],
            "name": state,
            "count": len(rows),
            "attribution": frame["attributionStatement"],
            "license": frame["license"],
            "records": base64.b64encode(gzip.compress(raw, mtime=0)).decode("ascii"),
        }
    return {"release": RELEASE, "source": SOURCE, "hashes": HASHES, "states": result}


if __name__ == "__main__":
    data = compile_states(Path(sys.argv[1]))
    dest = Path(__file__).with_name("src") / "math-standards.json"
    dest.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    print(
        len(data["states"]),
        "jurisdictions,",
        sum(v["count"] for v in data["states"].values()),
        "standards",
    )
