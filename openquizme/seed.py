"""Fictional school fixtures and independent practice examples. Never run on a school database."""

import json
from uuid import UUID, uuid4

from .auth import issue
from .db import ROOT
from .graph import load_graph


async def seed(conn):
    async with conn.transaction():
        await conn.execute("LOCK TABLE organization IN EXCLUSIVE MODE")
        if await conn.fetchval("SELECT EXISTS(SELECT FROM organization)"):
            raise RuntimeError("The demo requires an empty, dedicated database.")
        graph = await load_graph(conn)
        tokens = {}
        for prefix, school, classes in [
            ("", "Demo North", ["Math 6A", "Math 6B"]),
            ("other_", "Demo South", ["Math 6C"]),
        ]:
            org = await conn.fetchval(
                "INSERT INTO organization(name) VALUES($1) RETURNING id", school
            )

            async def member(label, name, role, section=None, *, org=org, prefix=prefix):
                who = await conn.fetchval(
                    """INSERT INTO person(school_id,display_name,role)
                  VALUES($1,$2,$3) RETURNING id""",
                    org,
                    name,
                    role,
                )
                if section:
                    await conn.execute(
                        """INSERT INTO organization_person_role
                        (school_id,class_id,person_id,role) VALUES($1,$2,$3,$4)""",
                        org,
                        section,
                        who,
                        role,
                    )
                tokens[prefix + label] = (await issue(conn, org, who, 24))["token"]

            await member("admin", "Demo Admin", "admin")
            for n, title in enumerate(classes):
                section = await conn.fetchval(
                    """INSERT INTO course_section(school_id,title,subject)
                    VALUES($1,$2,'Mathematics') RETURNING id""",
                    org,
                    title,
                )
                if n == 0:
                    await member("teacher", "Demo Teacher", "teacher", section)
                    await member("student", "Sam Example", "student", section)
                    await member("classmate", "Lee Example", "student", section)
                else:
                    await member("teacher2", "Second Teacher", "teacher", section)
                    await member("outside", "Robin Example", "student", section)
            await load_bank(conn, org, graph, randomize=bool(prefix))
        return tokens


async def load_bank(conn, org, graph, *, randomize=False):
    release = graph["release"]
    for item in json.loads((ROOT / "examples/bank.json").read_text()):
        key = uuid4() if randomize else UUID(item["id"])
        await conn.execute(
            """INSERT INTO assessment_item
           (id,school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published)
           VALUES($1,$2,$1,'Mathematics',$3,$4,$5,$6,$7,'Open Quiz original, 0BSD',true)""",
            key,
            org,
            item["grade"],
            item["itemType"],
            item["stem"],
            item["config"],
            item["rubric"],
        )
        await conn.execute(
            """INSERT INTO competency_def_association
            VALUES($1,$2,$3,$4,true,$5,'demo')""",
            org,
            key,
            release,
            UUID(item["standard"]),
            graph["standards"][item["standard"]]["code"],
        )
