"""Independent one-shot recovery exercise. No access to the operator's database."""

import asyncio
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from openquizme import db
from openquizme.school import seed_school
from openquizme.tour import temporary_database


def local_tool(url, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    options = parse_qs(urlsplit(url).query)
    env.update(
        PGHOST=options["host"][0],
        PGUSER=options["user"][0],
        PGDATABASE="postgres",
        PGPASSFILE=options["host"][0] + "/no-credentials",
    )
    subprocess.run(args, env=env, check=True)


async def inspect(url, *, create=False):
    pool = await db.pool(url)
    try:
        async with pool.acquire() as conn:
            if create:
                await db.migrate(conn)
                await seed_school(conn)
            # Compare every user table, including roster, attempts, grants and audit history.
            tables = await conn.fetch(
                "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
            )
            assert len(tables) > 20
            rows = {}
            for t in tables:
                name = t["tablename"]
                assert name.replace("_", "").isalnum()
                rows[name] = await conn.fetchval(
                    f'SELECT jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text) FROM "{name}" r'
                )
            assert rows["assessment_item_response"]
            await db.migrate(conn)
            return rows
    finally:
        await pool.close()


def main():
    with TemporaryDirectory() as scratch:
        archive = str(Path(scratch) / "school.dump")
        with temporary_database() as src:
            before = asyncio.run(inspect(src, create=True))
            local_tool(
                src,
                "pg_dump",
                "--format=custom",
                "--compress=0",
                "--no-privileges",
                "--file",
                archive,
            )
        with temporary_database() as dst:
            local_tool(
                dst,
                "pg_restore",
                "--exit-on-error",
                "--no-owner",
                "--no-privileges",
                "--single-transaction",
                "--dbname=postgres",
                archive,
            )
            after = asyncio.run(inspect(dst))
            if before != after:
                raise RuntimeError("Restored data differs from source")
            print(f"Verified {len(after)} tables in a clean cluster, including student answers.")


if __name__ == "__main__":
    main()
