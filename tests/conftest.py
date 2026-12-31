"""Use a unique empty schema inside a dedicated PostgreSQL test database."""

import asyncio
import os
from uuid import uuid4

import asyncpg
import pytest
from fastapi.testclient import TestClient

from openquizme import db
from openquizme.main import create_app
from openquizme.seed import seed


class Session:
    def __init__(self, client, tokens, url):
        self.client = client
        self.tokens = tokens
        self.url = url

    def call(self, who, path, method="GET", body=None, status=200, key=None, **params):
        headers = {}
        if who:
            headers["Authorization"] = "Bearer " + self.tokens[who]
        if key:
            headers["Idempotency-Key"] = key
        response = self.client.request(
            method, "/api/v1" + path, headers=headers, params=params, json=body
        )
        assert response.status_code == status, (method, path, response.status_code, status)
        assert "no-store" in response.headers["Cache-Control"]
        assert response.headers["X-Request-ID"]
        if status != 204:
            return response.json()

    def connect(self):
        g = self.call("teacher", "/me/agents", "POST", {"agentName": "Demo Coach"}, 201)
        self.tokens["agent"] = g["token"]
        return g["id"]

    def sql(self, sql, *args):
        async def run():
            c = await asyncpg.connect(self.url)
            try:
                return await c.fetchval(sql, *args)
            finally:
                await c.close()

        return asyncio.run(run())


def pytest_addoption(parser):
    parser.addoption(
        "--temporary-postgres",
        action="store_true",
        help="Create a private throwaway PostgreSQL cluster for the test suite.",
    )


@pytest.fixture(scope="session")
def database_url(request):
    if request.config.getoption("--temporary-postgres"):
        from openquizme.tour import temporary_database

        with temporary_database() as url:
            yield url
        return
    base = os.getenv("OPENQUIZME_TEST_DATABASE_URL")
    if not base:
        pytest.skip("Use --temporary-postgres or set OPENQUIZME_TEST_DATABASE_URL")
    yield base


@pytest.fixture
def s(database_url):
    base = database_url
    assert "search_path" not in base
    schema = "oq_test_" + uuid4().hex
    url = base + ("&" if "?" in base else "?") + "search_path=" + schema

    async def prepare():
        pool = await db.pool(url)
        try:
            async with pool.acquire() as conn:
                await conn.execute("CREATE SCHEMA " + schema)
                assert await conn.fetchval("SELECT current_schema()") == schema
                await db.migrate(conn)
                await db.migrate(conn)
                return await seed(conn)
        finally:
            await pool.close()

    async def clean():
        conn = await asyncpg.connect(base)
        try:
            await conn.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE")
        finally:
            await conn.close()

    try:
        tokens = asyncio.run(prepare())
        from tests.ts_server import node_client

        target = (
            node_client(url) if os.getenv("OQ_TYPESCRIPT") == "1" else TestClient(create_app(url))
        )
        with target as client:
            yield Session(client, tokens, url)
    finally:
        asyncio.run(clean())
