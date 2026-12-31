"""Additive roster imports and released grade extracts for a single school."""

import csv
import io
import unicodedata
from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import Field

from .auth import Actor, Teacher, missing
from .models import Strict
from .roster_import import ImportSummary, Preview, import_roster

router = APIRouter(tags=["Roster integration"])
Extract = Annotated[str, Field(min_length=1, max_length=2_000_000)]


class RosterUpload(Preview):
    schoolSourcedId: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[^\s\x00]+$"
    )
    usersCsv: Extract | None = None
    rolesCsv: Extract | None = None
    classesCsv: Extract | None = None
    enrollmentsCsv: Extract | None = None
    listCsv: Extract | None = None
    acceptedChanges: list[str] = Field(default_factory=list, max_length=20000)
    declinedMoves: list[str] = Field(default_factory=list, max_length=20000)


def invalid(message):
    raise HTTPException(422, message)


def rows(text, file, columns):
    if "\x00" in text:
        invalid(f"Unexpected control character in {file}.csv")
    try:
        reader = csv.DictReader(io.StringIO(text.removeprefix("\ufeff"), newline=""), strict=True)
        headers = reader.fieldnames or []
        required = set(columns.split()) | {"sourcedId"}
        if not required.issubset(headers) or len(set(headers)) != len(headers):
            invalid(f"Check the columns of {file}.csv")
        ids = set()
        for row in reader:
            loc = f"{file}.csv line {reader.line_num}"
            if None in row or None in row.values() or len(ids) >= 10000:
                invalid("Invalid field count or extract exceeds 10,000 records at " + loc)
            if any(not row[k].strip() or len(row[k]) > 180 for k in required):
                invalid("Missing or oversized required field at " + loc)
            if any(
                any(c.isspace() for c in row[k]) or len(row[k]) > 128
                for k in required
                if k.lower().endswith("sourcedid")
            ):
                invalid("Invalid external ID at " + loc)
            if row["sourcedId"] in ids:
                invalid("Repeated sourcedId at " + loc)
            ids.add(row["sourcedId"])
            if (
                row.get("status")
                or row.get("beginDate")
                or row.get("endDate")
                or row.get("dateLastModified")
                or row.get("password")
            ):
                invalid("Only active, undated bulk rows without credentials are accepted at " + loc)
            yield row, loc
        if not ids:
            invalid(f"Missing data in {file}.csv")
    except csv.Error:
        invalid(f"Malformed {file}.csv")


def parse(cmd):
    names = {}
    for r, loc in rows(cmd.usersCsv, "users", "givenName familyName enabledUser"):
        name = r["givenName"].strip() + " " + r["familyName"].strip()
        if len(name) > 180 or r["enabledUser"].lower() != "true":
            invalid("Expected a short name and enabled account at " + loc)
        names[r["sourcedId"]] = name
    people = {}
    for r, loc in rows(cmd.rolesCsv, "roles", "userSourcedId orgSourcedId role"):
        person = r["userSourcedId"]
        if (
            r["orgSourcedId"] != cmd.schoolSourcedId
            or person not in names
            or person in people
            or r["role"] not in ("teacher", "student")
        ):
            invalid("Expected one student or teacher role in this school for each user at " + loc)
        people[person] = (names[person], r["role"])
    if names.keys() != people.keys():
        invalid("Each user needs one role in this school")
    classes = {}
    for r, loc in rows(cmd.classesCsv, "classes", "title schoolSourcedId"):
        subject = r.get("subjects", "").strip() or "General"
        if r["schoolSourcedId"] != cmd.schoolSourcedId or len(subject) > 180:
            invalid(
                "Expected a class in this school and a subject of at most 180 characters at " + loc
            )
        classes[r["sourcedId"]] = (r["title"].strip(), subject)
    memberships = set()
    for r, loc in rows(
        cmd.enrollmentsCsv, "enrollments", "userSourcedId classSourcedId schoolSourcedId role"
    ):
        key = (r["userSourcedId"], r["classSourcedId"])
        if (
            r["schoolSourcedId"] != cmd.schoolSourcedId
            or key[0] not in people
            or key[1] not in classes
            or people[key[0]][1] != r["role"]
            or key in memberships
        ):
            invalid("Enrollment conflicts with provided users, roles or classes at " + loc)
        memberships.add(key)
    return people, classes, memberships


@router.post("/admin/imports/oneroster")
async def import_oneroster(a: Actor, cmd: RosterUpload) -> ImportSummary:
    """Preview a single-school additive import. Repeat with apply=true and previewId to commit.

    Supply CSV contents for active users, roles, classes and enrollments using OneRoster 1.2 column
    names, or listCsv alone with name,class and optional id columns on the school service.
    Only a personal admin can accept specific previewed changes via acceptedChanges.
    A personal admin may send move IDs in declinedMoves to keep the old enrollment for this
    incoming class set. Undecided moves are offered again. Omitting a row never removes access.
    """
    a.require("admin")
    if (
        cmd.listCsv
        or cmd.acceptedChanges
        or cmd.declinedMoves
        or not all(
            (cmd.schoolSourcedId, cmd.usersCsv, cmd.rolesCsv, cmd.classesCsv, cmd.enrollmentsCsv)
        )
    ):
        invalid("Use the school service for lists and change reviews.")
    return await import_roster(a, cmd, *parse(cmd), school_source=cmd.schoolSourcedId)


class GradebookFields(Strict):
    categorySourcedId: str = Field(min_length=1, max_length=128, pattern=r"^[^\s\x00]+$")
    academicSessionSourcedId: str = Field(min_length=1, max_length=128, pattern=r"^[^\s\x00]+$")
    fallbackDueDate: date | None = None


class ResultsExtract(Strict):
    lineItemsCsv: str
    resultsCsv: str
    exported: int
    pending: int


def _csv(columns, records):
    out = io.StringIO(newline="")
    writer = csv.writer(out, quoting=csv.QUOTE_ALL)
    writer.writerow(columns.split())
    for row in records:
        # Reject dangerous cells rather than altering IDs or titles on the way to the SIS.
        for value in row:
            if isinstance(value, str) and (
                unicodedata.normalize("NFKC", value).lstrip().startswith(("=", "+", "-", "@"))
                or any(unicodedata.category(c) in {"Cc", "Cf"} for c in value)
            ):
                raise HTTPException(409, "A title or identifier cannot be safely exported as CSV.")
        writer.writerow(row)
    return out.getvalue()


@router.post("/classes/{classId}/assignments/{assignmentId}/exports/oneroster")
async def export_oneroster(
    a: Teacher, classId: UUID, assignmentId: UUID, cmd: GradebookFields
) -> ResultsExtract:
    """Export OneRoster 1.2 gradebook extracts for one active assignment.

    Requires matching roster IDs and district category and academic session identifiers.
    Only released, complete first-attempt scores with teacher corrections are exported.
    Pending counts unreleased or incomplete work. Dates are UTC.
    """
    a.resource = assignmentId
    task = await a.db.fetchrow(
        """SELECT f.title,(f.created_at AT TIME ZONE 'UTC')::date AS assigned,
               (f.due_at AT TIME ZONE 'UTC')::date AS due,
               c.external_id AS section,o.roster_source_id AS school,
               (SELECT count(*) FROM assessment_form_section_item WHERE assignment_id=f.id) AS total
           FROM assessment_form f JOIN course_section c ON c.id=f.class_id
           JOIN organization o ON o.id=f.school_id
           WHERE f.school_id=$1 AND f.class_id=$2 AND f.id=$3 AND f.status='active'
           FOR SHARE OF f,c,o""",
        a.school,
        classId,
        assignmentId,
    )
    if not task:
        raise missing()
    if not task["section"] or not task["school"]:
        raise HTTPException(
            409, "Import the associated OneRoster school and class before exporting."
        )
    due = task["due"] or cmd.fallbackDueDate
    if not due or due < task["assigned"]:
        raise HTTPException(422, "A due date on or after the assignment date is required.")
    lines = _csv(
        "sourcedId status dateLastModified title description assignDate dueDate classSourcedId "
        "categorySourcedId academicSessionSourcedId resultValueMin resultValueMax schoolSourcedId",
        [
            [
                assignmentId,
                None,
                None,
                task["title"],
                None,
                task["assigned"],
                due,
                task["section"],
                cmd.categorySourcedId,
                cmd.academicSessionSourcedId,
                0,
                task["total"],
                task["school"],
            ]
        ],
    )
    progress = await a.db.fetch(
        """SELECT p.external_id AS learner,d.can_score,r.participant_session_id AS result_id,
                  count(r.id) AS answered,sum(r.effective_score) AS points,
                  (max(greatest(r.submitted_at,v.changed)) AT TIME ZONE 'UTC')::date AS graded
           FROM learner_delivery d JOIN person p ON p.id=d.learner_id AND p.active
           JOIN organization_person_role m ON m.class_id=d.class_id AND m.person_id=p.id AND m.active
           LEFT JOIN reviewed_answer r ON r.assignment_id=d.assignment_id
             AND r.learner_id=d.learner_id AND r.attempt_number=1
           LEFT JOIN LATERAL (
               SELECT max(created_at) AS changed FROM response_review
               WHERE response_id=r.id AND override_value IS NOT NULL
           ) v ON true
           WHERE d.school_id=$1 AND d.class_id=$2 AND d.assignment_id=$3
           GROUP BY p.id,d.can_score,r.participant_session_id
           ORDER BY p.external_id,p.id""",
        a.school,
        classId,
        assignmentId,
    )
    rows = []
    for r in progress:
        if not r["can_score"] or r["answered"] != task["total"]:
            continue
        if not r["learner"]:
            raise HTTPException(409, "A completed result has no student roster ID.")
        rows.append(
            [
                r["result_id"],
                None,
                None,
                assignmentId,
                r["learner"],
                "fully graded",
                r["points"],
                r["graded"],
                None,
                None,
                task["section"],
                None,
                None,
                None,
                None,
            ]
        )
    results = _csv(
        "sourcedId status dateLastModified lineItemSourcedId studentSourcedId scoreStatus score "
        "scoreDate comment textScore classSourcedId inProgress incomplete late missing",
        rows,
    )
    return ResultsExtract(
        lineItemsCsv=lines,
        resultsCsv=results,
        exported=len(rows),
        pending=len(progress) - len(rows),
    )
