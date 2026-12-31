"""Offline Google Classroom course + roster pages. No OAuth token or network calls."""

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .auth import Actor
from .models import Title
from .roster_import import ImportSummary, Preview, import_roster

router = APIRouter(tags=["Roster integration"])
GoogleID = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$")]


# Ignore optional Google resource fields such as photoUrl, emailAddress and alternateLink.
# They are neither stored nor used to establish identity.
class Course(BaseModel):
    id: GoogleID
    name: Title
    section: str = Field(default="", max_length=180, pattern=r"^[^\x00]*$")
    courseState: Literal["ACTIVE"]


class Name(BaseModel):
    fullName: Title | None = None
    givenName: Title | None = None
    familyName: Title | None = None


class Profile(BaseModel):
    id: GoogleID
    name: Name


class Member(BaseModel):
    courseId: GoogleID
    userId: GoogleID
    profile: Profile


class Students(BaseModel):
    students: list[Member] = Field(min_length=1, max_length=5000)
    nextPageToken: str | None = None


class Teachers(BaseModel):
    teachers: list[Member] = Field(min_length=1, max_length=100)
    nextPageToken: str | None = None


class ClassroomUpload(Preview):
    course: Course
    students: Students
    teachers: Teachers


@router.post("/admin/imports/google-classroom")
async def import_google_classroom(a: Actor, cmd: ClassroomUpload) -> ImportSummary:
    """Preview an offline Google Classroom Course, students.list and teachers.list snapshot.

    Combine pages first. Existing Google IDs match only within this school. A human
    administrator must explicitly resolve every possible duplicate before applying.
    No missing rows are removed. This import cannot enable login.
    """
    a.require("admin")
    if cmd.students.nextPageToken or cmd.teachers.nextPageToken:
        raise HTTPException(422, "Include all roster pages before import.")
    course = cmd.course
    title = " · ".join(filter(None, [course.name.strip(), course.section.strip()]))
    if len(title) > 180:
        raise HTTPException(422, "Course title and section together exceed 180 characters.")
    people = {}
    for role, members in (("student", cmd.students.students), ("teacher", cmd.teachers.teachers)):
        for member in members:
            if (
                member.courseId != course.id
                or member.userId != member.profile.id
                or member.userId == "me"
                or member.userId in people
            ):
                raise HTTPException(
                    422, "Check course IDs, profile IDs and duplicate roster entries."
                )
            name = member.profile.name
            label = (
                name.fullName or " ".join(filter(None, [name.givenName, name.familyName]))
            ).strip()
            if not label or len(label) > 180:
                raise HTTPException(422, "Each Google profile needs a name of 1–180 characters.")
            people[member.userId] = (label, role)
    return await import_roster(
        a, cmd, people, {course.id: (title, "General")}, {(person, course.id) for person in people}
    )
