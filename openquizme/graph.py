"""Install optional standards and component metadata independently of school question banks."""

import argparse
import asyncio
import json
from pathlib import Path
from uuid import UUID

from .components import load_components
from .db import ROOT, migrate, pool


async def load_graph(
    conn, source=ROOT / "examples/standards.json", components=ROOT / "examples/components.json"
):
    graph = json.loads(source.read_text())
    release = graph["release"]
    for key, f in graph["frameworks"].items():
        await conn.execute(
            "INSERT INTO competency_framework VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
            release,
            UUID(key),
            f["subject"],
            f["jurisdiction"],
            f["title"],
        )
    for key, s in graph["standards"].items():
        await conn.execute(
            "INSERT INTO competency_definition VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
            release,
            UUID(key),
            UUID(s["framework"]),
            s["code"],
            s["statement"],
            s["attribution"],
            s["license"],
        )
    for origin, target, relation, similarity in graph["links"]:
        await conn.execute(
            "INSERT INTO standard_link VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
            release,
            UUID(origin),
            UUID(target),
            relation,
            similarity,
        )
    if components:
        await load_components(conn, components)
    return graph


async def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--standards", type=Path, required=True)
    p.add_argument("--components", type=Path)
    args = p.parse_args()
    database = await pool()
    try:
        async with database.acquire() as conn:
            await migrate(conn)
            async with conn.transaction():
                graph = await load_graph(conn, args.standards, args.components)
                print(
                    f"Installed or matched {len(graph['standards'])} standards in {graph['release']}."
                )
    finally:
        await database.close()


if __name__ == "__main__":
    asyncio.run(main())
