"""Local setup tools. Demo credentials are never printed or overwritten."""

import argparse
import asyncio
import json
import os
from pathlib import Path
from uuid import UUID

from . import db
from .catalog import import_bank
from .seed import seed


async def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("action", choices=["migrate", "demo", "contract", "import-bank"])
    cli.add_argument("--school", type=UUID)
    cli.add_argument("--file", type=Path)
    args = cli.parse_args()
    if args.action == "import-bank" and (not args.school or not args.file):
        cli.error("import-bank requires --school and --file")
    if args.action == "contract":
        from .contract import agent_schema
        from .main import app

        (db.ROOT / "docs/openapi.json").write_text(json.dumps(app.openapi(), indent=2) + "\n")
        (db.ROOT / "docs/agent-openapi.json").write_text(
            json.dumps(agent_schema(app.openapi()), indent=2) + "\n"
        )
        (db.ROOT / "docs/admin-agent-openapi.json").write_text(
            json.dumps(agent_schema(app.openapi(), "admin"), indent=2) + "\n"
        )
        return
    pool = await db.pool()
    try:
        async with pool.acquire() as conn:
            await db.migrate(conn)
            if args.action == "import-bank":
                n = await import_bank(conn, args.school, args.file)
                print(f"Activated {n} new questions.")
            elif args.action == "demo":
                output = Path("tokens.local")
                fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    async with conn.transaction():
                        with os.fdopen(fd, "w") as file:
                            json.dump(await seed(conn), file)
                except BaseException:
                    output.unlink(missing_ok=True)
                    raise
                print(
                    "Demo ready. Private sign-in credentials in tokens.local expire after 24 hours."
                )
            else:
                print("Migrations applied.")
    finally:
        await pool.close()


if __name__ == "__main__":
    asyncio.run(main())
