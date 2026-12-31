"""Operator-only import of Learning Commons Learning Components and active supports edges."""

import argparse
import asyncio
import json
from pathlib import Path
from uuid import UUID

from . import db


async def load_components(conn, path):
    """Intersect a trusted projection with standards installed for that release."""
    data = json.loads(Path(path).read_bytes())
    release = data["release"]
    async with conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(746221958)")
        installed = {
            str(r["id"])
            for r in await conn.fetch(
                "SELECT id FROM competency_definition WHERE release=$1", release
            )
        }
        pairs = []
        nodes = []
        for node in data["components"]:
            ids = installed.intersection(node["supports"])
            if ids:
                key = UUID(node["id"])
                nodes.append(
                    (release, key, node["description"], node["attribution"], node["license"])
                )
                pairs.extend((release, key, UUID(target)) for target in sorted(ids))
        if not pairs:
            raise ValueError("Install the matching standards first.")
        await conn.executemany(
            """INSERT INTO learning_component
             (release,id,description,attribution,license) VALUES($1,$2,$3,$4,$5)
             ON CONFLICT DO NOTHING""",
            nodes,
        )
        await conn.executemany(
            """INSERT INTO component_support
             (release,component_id,standard_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING""",
            pairs,
        )
        return len(nodes), len(pairs)


async def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--file", required=True, type=Path)
    args = p.parse_args()
    pool = await db.pool()
    try:
        async with pool.acquire() as conn:
            await db.migrate(conn)
            n, m = await load_components(conn, args.file)
            print(f"Matched {n} components and {m} links to installed standards.")
    finally:
        await pool.close()


if __name__ == "__main__":
    asyncio.run(main())
