"""Shared preview, identity review and atomic roster writes for offline imports."""

import hashlib
import json
import unicodedata
from collections import Counter, defaultdict
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import Field, model_validator

from .models import Strict

Kind = Literal["person", "class"]


class Existing(Strict):
    id: UUID
    label: str
    externalId: str | None
    googleId: str | None
    canLink: bool


class Ambiguity(Strict):
    kind: Kind
    sourceId: str
    label: str
    role: Literal["teacher", "student", "class"]
    repeatedInFile: bool
    candidates: list[Existing]


class Resolution(Strict):
    kind: Kind
    sourceId: str = Field(min_length=1, max_length=128)
    action: Literal["create", "link"]
    existingId: UUID | None = None

    @model_validator(mode="after")
    def target(self):
        if (self.action == "link") != (self.existingId is not None):
            raise ValueError("Only links need an existingId")
        return self


class Preview(Strict):
    apply: bool = Field(default=False, strict=True)
    previewId: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    decisions: list[Resolution] = Field(default_factory=list, max_length=10000)


class ImportSummary(Strict):
    applied: bool
    previewId: str
    newPeople: int
    newClasses: int
    newMemberships: int
    duplicateNameCount: int
    review: list[Ambiguity]
    skipped: list[str] = Field(default_factory=list)
    changes: list[dict[str, str]] = Field(default_factory=list)


def _normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _matches(kind, records, current, column):
    # Exact source IDs are the only automatic match. Name checks only raise questions.
    ids = {r[column]: r for r in current if r[column] is not None}
    names = defaultdict(list)
    for r in current:
        names[_normalize(r["label"])].append(r)
    incoming = Counter(_normalize(value[0]) for value in records.values())
    linked = {}
    review = []
    for source, (label, detail) in sorted(records.items()):
        key = _normalize(label)
        role = detail if kind == "person" else "class"
        if old := ids.get(source):
            if (
                not old["active"]
                or _normalize(old["label"]) != key
                or old["role"] != role
                or (kind == "class" and column == "external_id" and old["subject"] != detail)
            ):
                raise HTTPException(
                    409,
                    "Existing record differs or is inactive. Review the directory before retrying.",
                )
            linked[source] = old["id"]
        elif names[key] or incoming[key] > 1:
            if len(names[key]) > 50:
                raise HTTPException(409, "Too many similar records. Reconcile the directory first.")
            candidates = [
                Existing(
                    id=r["id"],
                    label=r["label"],
                    externalId=r["external_id"],
                    googleId=r["google_id"],
                    canLink=r["active"] and r["role"] == role and r[column] is None,
                )
                for r in names[key]
            ]
            review.append(
                Ambiguity(
                    kind=kind,
                    sourceId=source,
                    label=label,
                    role=role,
                    repeatedInFile=incoming[key] > 1,
                    candidates=candidates,
                )
            )
    return linked, review


def _review(a, cmd, issues, people, sections):
    if not cmd.apply:
        if cmd.decisions:
            raise HTTPException(422, "Send decisions only with the final apply request.")
        return
    if issues:
        a.require("admin", personal=True)
    choices = {(r.kind, r.sourceId): r for r in cmd.decisions}
    if len(choices) != len(cmd.decisions) or choices.keys() != {
        (r.kind, r.sourceId) for r in issues
    }:
        raise HTTPException(409, "Review every ambiguous record once before applying.")
    occupied = set(people.values()) | set(sections.values())
    for issue in issues:
        choice = choices[(issue.kind, issue.sourceId)]
        if choice.action == "link":
            if choice.existingId in occupied or not any(
                c.id == choice.existingId and c.canLink for c in issue.candidates
            ):
                raise HTTPException(409, "That record is unavailable for this link.")
            occupied.add(choice.existingId)
            target = people if issue.kind == "person" else sections
            target[issue.sourceId] = choice.existingId


async def _write(a, people, classes, members, pids, cids, column):
    # Both identifiers below are selected exclusively by the server.
    for kind, records, ids in (("person", people, pids), ("course_section", classes, cids)):
        name, detail = ("display_name", "role") if kind == "person" else ("title", "subject")
        new = []
        links = []
        for source, (label, value) in records.items():
            if source not in ids:
                ids[source] = uuid4()
                new.append([str(ids[source]), source, label, value])
            else:
                links.append([str(ids[source]), source, value])
        if new:
            await a.db.execute(
                f"""INSERT INTO {kind}(school_id,id,{column},{name},{detail})
                SELECT $1,(v->>0)::uuid,v->>1,v->>2,v->>3 FROM jsonb_array_elements($2::jsonb) v""",
                a.school,
                new,
            )
        if links:
            # A school can import Google first and attach a verified SIS ID later.
            subject = (
                ", subject=v->>2" if kind == "course_section" and column == "external_id" else ""
            )
            await a.db.execute(
                f"""UPDATE {kind} SET {column}=v->>1{subject} FROM jsonb_array_elements($2::jsonb) v
                WHERE school_id=$1 AND id=(v->>0)::uuid AND {column} IS NULL""",
                a.school,
                links,
            )
    await a.db.execute(
        """INSERT INTO organization_person_role(school_id,class_id,person_id,role)
           SELECT $1,(v->>0)::uuid,(v->>1)::uuid,v->>2 FROM jsonb_array_elements($2::jsonb) v
           ON CONFLICT(class_id,person_id) DO NOTHING""",
        a.school,
        [[str(cids[c]), str(pids[p]), people[p][1]] for p, c in sorted(members)],
    )


async def import_roster(a, cmd, people, sections, members, school_source=None):
    a.require("admin")
    column = "external_id" if school_source is not None else "google_id"
    bound = await a.db.fetchval("SELECT roster_source_id FROM organization WHERE id=$1", a.school)
    if school_source is not None and bound is not None and bound != school_source:
        raise HTTPException(409, "This school uses a different roster source ID")
    existing_people = await a.db.fetch(
        """SELECT id,display_name AS label,role,active,external_id,google_id FROM person
        WHERE school_id=$1 AND role!='admin' ORDER BY id""",
        a.school,
    )
    existing_sections = await a.db.fetch(
        """SELECT id,title AS label,'class' AS role,true AS active,external_id,google_id,subject
        FROM course_section WHERE school_id=$1 ORDER BY id""",
        a.school,
    )
    pids, people_review = _matches("person", people, existing_people, column)
    cids, section_review = _matches("class", sections, existing_sections, column)
    issues = people_review + section_review
    old_members = await a.db.fetch(
        """SELECT person_id,class_id,active FROM organization_person_role
        WHERE school_id=$1 AND person_id=ANY($2::uuid[]) AND class_id=ANY($3::uuid[])
        ORDER BY person_id,class_id""",
        a.school,
        [*pids.values(), *(c.id for r in people_review for c in r.candidates if c.canLink)],
        [*cids.values(), *(c.id for r in section_review for c in r.candidates if c.canLink)],
    )
    existing = {(r["person_id"], r["class_id"]): r["active"] for r in old_members}
    state = [
        str(a.school),
        column,
        school_source,
        people,
        sections,
        sorted(members),
        pids,
        cids,
        [r.model_dump() for r in issues],
        list(existing.items()),
    ]
    fingerprint = hashlib.sha256(
        json.dumps(state, sort_keys=True, default=str).encode()
    ).hexdigest()
    if cmd.apply and cmd.previewId != fingerprint:
        raise HTTPException(409, "Preview the current roster before applying")
    _review(a, cmd, issues, pids, cids)
    current = [existing.get((pids.get(p), cids.get(c))) for p, c in members]
    if False in current:
        raise HTTPException(
            409, "An enrollment was withdrawn. Resolve it explicitly before importing."
        )
    result = ImportSummary(
        applied=cmd.apply,
        previewId=fingerprint,
        newPeople=len(people) - len(pids),
        newClasses=len(sections) - len(cids),
        newMemberships=current.count(None),
        duplicateNameCount=sum(
            n > 1 for n in Counter(_normalize(v[0]) for v in people.values()).values()
        ),
        review=[] if cmd.apply else issues,
    )
    if cmd.apply:
        if school_source is not None and bound is None:
            await a.db.execute(
                "UPDATE organization SET roster_source_id=$2 WHERE id=$1", a.school, school_source
            )
        await _write(a, people, sections, members, pids, cids, column)
        a.resource = a.school
    return result
