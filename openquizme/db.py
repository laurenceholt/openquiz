"""Connection and migration helpers shared by the service and local tools."""

import hashlib
import json
import os
import re
from pathlib import Path

import asyncpg

ROOT = Path(__file__).resolve().parents[1]


async def configure(conn):
    await conn.set_type_codec("jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


async def pool(url=None):
    return await asyncpg.create_pool(
        url or os.environ["DATABASE_URL"],
        min_size=1,
        max_size=8,
        command_timeout=15,
        init=configure,
        server_settings={"timezone": "UTC"},
    )


async def migrate(conn):
    paths = sorted((ROOT / "migrations").glob("*.sql"))
    seen = {}
    for path in paths:
        match = re.match(r"[0-9]+", path.name)
        if not match:
            continue
        number = int(match[0])
        if number in seen:
            raise RuntimeError(
                f"Duplicate migration number {number}: {seen[number]} and {path.name}. "
                "Resolve the duplicate before continuing."
            )
        seen[number] = path.name

    async with conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(746221956)")
        await conn.execute("""CREATE TABLE IF NOT EXISTS oq_migrations(
            name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz DEFAULT now())""")
        for path in paths:
            sql = path.read_text()
            checksum = hashlib.sha256(sql.encode()).hexdigest()
            prior = await conn.fetchval(
                "SELECT checksum FROM oq_migrations WHERE name=$1", path.name
            )
            if prior and prior != checksum:
                raise RuntimeError(f"Migration changed after application: {path.name}")
            if not prior:
                await conn.execute(sql)
                await conn.execute(
                    "INSERT INTO oq_migrations(name,checksum) VALUES ($1,$2)", path.name, checksum
                )
