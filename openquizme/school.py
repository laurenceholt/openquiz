"""Fictional people for the disposable walkthrough only. Never installed on the core server."""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from fastapi import Response

from .assignments import assign
from .auth import Access, issue
from .db import ROOT
from .graph import load_graph
from .models import Assign, Submission
from .practice import respond
from .seed import load_bank


async def seed_school(conn):
    school = json.loads((ROOT / "examples/school.json").read_text())
    async with conn.transaction():
        if await conn.fetchval("SELECT EXISTS(SELECT FROM organization)"):
            raise RuntimeError("Use a fresh database for the walkthrough.")
        org = await conn.fetchval(
            "INSERT INTO organization(name) VALUES($1) RETURNING id", school["name"]
        )
        await load_bank(conn, org, await load_graph(conn))
        people = {}
        accounts = []
        sections = {}

        async def person(name, role):
            if name in people:
                return people[name]
            uid = await conn.fetchval(
                """INSERT INTO person(school_id,display_name,role)
                VALUES($1,$2,$3) RETURNING id""",
                org,
                name,
                role,
            )
            login = await issue(conn, org, uid, 24)
            people[name] = Access(conn, org, uid, role, login["id"], None)
            accounts.append({"id": str(uid), "name": name, "role": role, "token": login["token"]})
            return people[name]

        await person(school["admin"], "admin")
        for name in school["teachers"]:
            await person(name, "teacher")
        for group in school["classes"]:
            section = await conn.fetchval(
                """INSERT INTO course_section(school_id,title,subject)
                VALUES($1,$2,'Mathematics') RETURNING id""",
                org,
                group["title"],
            )
            sections[group["title"]] = (section, people[group["teachers"][0]])
            for role in ["student", "teacher"]:
                for name in group[role + "s"]:
                    who = await person(name, role)
                    await conn.execute(
                        """INSERT INTO organization_person_role
                        (school_id,class_id,person_id,role) VALUES($1,$2,$3,$4)""",
                        org,
                        section,
                        who.person,
                        role,
                    )

        for n, task in enumerate(school["assignments"]):
            section, teacher = sections[task["classTitle"]]
            due = datetime.now(UTC) + timedelta(days=task["dueInDays"])
            cmd = Assign(title=task["title"], wholeClass=True, itemIds=task["itemIds"], dueAt=due)
            assignment = await assign(section, cmd, teacher, Response(), f"sample-{n}")
            for name, answers in task["responses"].items():
                for item, answer in zip(cmd.itemIds, answers):
                    submission = Submission(submissionId=uuid4(), itemId=item, answer=answer)
                    await respond(section, assignment["id"], submission, people[name], Response())
            if task["dueInDays"] < 0:
                await conn.execute(
                    "UPDATE assessment_form SET created_at=due_at-interval '2 days' WHERE id=$1",
                    assignment["id"],
                )
                await conn.execute(
                    "UPDATE assessment_item_response SET submitted_at=$1 WHERE assignment_id=$2",
                    due - timedelta(hours=1),
                    assignment["id"],
                )
                await conn.execute(
                    "UPDATE assessment_participant_session SET started_at=$1 WHERE assignment_id=$2",
                    due - timedelta(hours=2),
                    assignment["id"],
                )
    return {"school": school["name"], "accounts": accounts}
