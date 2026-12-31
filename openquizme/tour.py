"""Opt-in, loopback-only walkthrough. This process owns a disposable, isolated cluster."""

import asyncio
import os
import shutil
import subprocess
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

import uvicorn
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import db
from .main import create_app
from .school import seed_school


@contextmanager
def temporary_database():
    # Never accept a database URL or use a local school's tables for the walkthrough.
    binary = shutil.which("initdb")
    if not binary:
        raise SystemExit("Add PostgreSQL 17's bin directory to PATH to run the walkthrough.")
    pg = Path(binary).resolve().parent
    with TemporaryDirectory(prefix="oq_", dir="/tmp") as root:
        data = Path(root) / "db"

        def run(name, *args):
            subprocess.run(
                [str(pg / name), *args],
                check=True,
                stdout=subprocess.DEVNULL,
                env={k: v for k, v in os.environ.items() if not k.startswith("PG")},
            )

        run(
            "initdb",
            "-D",
            str(data),
            "-U",
            "oq_tour",
            "--no-locale",
            "-E",
            "UTF8",
            "--auth-local=trust",
            "--auth-host=reject",
        )
        control = ["-D", str(data), "-w"]
        run(
            "pg_ctl",
            *control,
            "-l",
            str(Path(root) / "pg.log"),
            "-o",
            f"-h '' -k {root} -c unix_socket_permissions=0700 -c max_connections=20 -c shared_buffers=32MB",
            "start",
        )
        try:
            yield "postgresql:///postgres?" + urlencode({"user": "oq_tour", "host": root})
        finally:
            run("pg_ctl", *control, "-m", "fast", "stop")


async def prepare(url):
    pool = await db.pool(url)
    try:
        async with pool.acquire() as conn:
            await db.migrate(conn)
            from .catalog import import_bank

            roles = await seed_school(conn)
            roles["followUp"] = True
            pack = db.ROOT / "private-bank/variants.json.gz"
            if pack.is_file():
                school = await conn.fetchval("SELECT id FROM organization")
                await import_bank(conn, school, pack)
                if pack.with_name("components.json").is_file():
                    from .components import load_components

                    await load_components(conn, pack.with_name("components.json"))
                roles["catalog"] = True
            return roles
    finally:
        await pool.close()


def walkthrough(url):
    roles = asyncio.run(prepare(url))
    app = create_app(url)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])
    assets = db.ROOT / "examples" / "tour"

    @app.middleware("http")
    async def private(request: Request, call_next):
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"
        )
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @app.post("/tour/session", include_in_schema=False)
    async def fixtures(request: Request):
        # This demo deliberately offers all three roles. There is no login bypass in the API server.
        if request.headers.get("x-oq-demo") != "1" or request.headers.get("origin") != str(
            request.base_url
        ).rstrip("/"):
            raise HTTPException(403)
        return roles

    @app.get("/", include_in_schema=False)
    async def index():
        return FileResponse(assets / "index.html")

    @app.get("/tour/{file}", include_in_schema=False)
    async def asset(file: str):
        if file not in {
            "style.css",
            "open-quiz-site.css",
            "open-quiz-motion.js",
            "open-quiz-logo.svg",
            "hand-1.svg",
            "hand-2.svg",
            "hand-3.svg",
            "hand-4.svg",
            "apple-touch-icon.png",
            "favicon.svg",
            "favicon.ico",
            "onest.woff2",
            "onest-LICENSE.txt",
            "tour.js",
            "coach.js",
            "phone.js",
            "transport.js",
            "ui.js",
            "admin.js",
            "teacher.js",
            "compose.js",
            "content.js",
            "latex.js",
            "student.js",
            "grid.js",
            "player.js",
            "speech.js",
        }:
            raise HTTPException(404)
        return FileResponse(assets / file)

    return app


if __name__ == "__main__":
    with temporary_database() as url:
        uvicorn.run(
            walkthrough(url), host="127.0.0.1", port=8765, access_log=False, proxy_headers=False
        )
