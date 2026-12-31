"""Real TCP, stdio and PostgreSQL on disposable test schools only."""

import asyncio
import json
import os
import socket
import sys
import threading
import time
from contextlib import contextmanager
from uuid import uuid4

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from openquizme.agent import inventory, origin
from openquizme.web import FILES, school_app
from tests.ts_server import node_client


def test_installed_web_has_no_demo(s):
    target = (
        node_client(s.url, web=True)
        if os.getenv("OQ_TYPESCRIPT") == "1"
        else TestClient(school_app(s.url))
    )
    with target as c:
        page = c.get("/")
        assert "demo" not in page.text.lower()
        assert "frame-ancestors 'none'" in page.headers["content-security-policy"]
        assert "no-store" in page.headers["cache-control"]
        assert c.post("/tour/session", headers={"X-OQ-Demo": "1"}).status_code in (404, 405)
        for file in FILES:
            assert c.get("/tour/" + file).status_code == 200
        assert "joinCode" in c.get("/tour/transport.js").text
        assert c.get("/tour/school.js").status_code == 404
        assert c.get("/api/v1/classes").status_code == 401


def test_tool_schemas():
    for role in ("teacher", "admin"):
        tools = inventory(role)
        assert "approve_agent" not in tools and "respond" not in tools
        for _, _, _, schema in tools.values():
            Draft202012Validator.check_schema(schema)
    for bad in (
        "http://school.invalid",
        "https://name:key@school.invalid",
        "https://example.com/login",
        "https://example.com?token=x",
    ):
        with pytest.raises(ValueError):
            origin(bad)


@contextmanager
def local_school(s):
    if os.getenv("OQ_TYPESCRIPT") == "1":
        with node_client(s.url, web=True) as c:
            yield str(c.base_url).rstrip("/")
        return
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        api = uvicorn.Server(
            uvicorn.Config(
                school_app(s.url),
                access_log=False,
                log_level="error",
                ws="none",
                proxy_headers=False,
            )
        )
        thread = threading.Thread(target=api.run, kwargs={"sockets": [bound]}, daemon=True)
        thread.start()
        try:
            end = time.monotonic() + 6
            while not api.started and time.monotonic() < end:
                time.sleep(0.01)
            assert api.started
            yield "http://127.0.0.1:" + str(bound.getsockname()[1])
        finally:
            api.should_exit = True
            thread.join(timeout=5)
            assert not thread.is_alive()


@pytest.mark.parametrize("role", ["admin", "teacher"])
def test_stdio(s, tmp_path, role):
    mcp = pytest.importorskip("mcp")
    from mcp.client.stdio import StdioServerParameters, stdio_client

    grant = s.call(role, "/me/agents", "POST", {"agentName": "Local client"}, 201)
    f = tmp_path / "grant.json"
    f.touch(mode=0o600)

    async def check(base):
        f.write_text(json.dumps({"origin": base, "token": grant["token"]}))
        config = StdioServerParameters(
            command=sys.executable,
            args=["-m", "openquizme.agent", "--origin", base, "--grant-file", str(f)],
        )
        if os.getenv("OQ_TYPESCRIPT") == "1":
            from pathlib import Path

            config = StdioServerParameters(
                command="node",
                args=["--import", "tsx", "src/agent.ts", "--origin", base, "--grant-file", str(f)],
                cwd=Path(__file__).resolve().parents[1] / "school-ts",
            )
        async with (
            stdio_client(config) as (reader, writer),
            mcp.ClientSession(reader, writer) as client,
        ):
            await client.initialize()
            names = {t.name for t in (await client.list_tools()).tools}
            expected = set(inventory(role))
            if role == "teacher" and os.getenv("OQ_TYPESCRIPT") == "1":
                expected.update(
                    {
                        "return_activity",
                        "request_cards",
                        "preview_correction",
                        "correct_question",
                        "add_recipient",
                        "remove_recipient",
                        "restart_quiz",
                        "restart_history",
                        "get_delivery",
                        "get_accommodations",
                        "set_accommodations",
                    }
                )
            if role == "admin" and os.getenv("OQ_TYPESCRIPT") == "1":
                expected.update(
                    {
                        "user_events",
                        "agent_events",
                        "paste_students",
                        "request_invitations",
                        "prepare_records",
                        "archived_classes",
                        "set_class_archive",
                        "math_frameworks",
                        "install_math_framework",
                    }
                )
                assert names.isdisjoint({"delete_student", "delete_class_work", "export_student"})
                target = s.call("student", "/me")["personId"]
                review = await client.call_tool(
                    "prepare_records", {"body": {"action": "delete_student", "targetId": target}}
                )
                assert not review.isError
                assert review.structuredContent["link"] == "/#records=delete_student/" + target
                assert "confirmation" not in review.structuredContent
                assert s.call("student", "/me")["personId"] == target
                for action in ("user_events", "agent_events"):
                    history = await client.call_tool(action, {"limit": 10})
                    assert not history.isError
                    assert all(
                        bool(row["agentName"]) == (action == "agent_events")
                        for row in history.structuredContent["data"]
                    )
            assert names == expected
            classes = await client.call_tool("classes", {})
            assert not classes.isError
            section = classes.structuredContent["data"][0]["id"]
            if role == "teacher":
                if os.getenv("OQ_TYPESCRIPT") == "1":
                    learner = s.call("teacher", "/classes/" + section + "/learners")["data"][0]
                    report = await client.call_tool(
                        "return_activity", {"classId": section, "learnerId": learner["id"]}
                    )
                    assert not report.isError and report.structuredContent["matchedCount"] == 0
                item = s.call("teacher", "/items")["data"][0]
                args = {
                    "classId": section,
                    "Idempotency-Key": str(uuid4()),
                    "body": {"title": "MCP lab", "wholeClass": True, "itemIds": [item["id"]]},
                }
                created = await client.call_tool("assign", args)
                assert not created.isError and created.structuredContent["title"] == "MCP lab"
                retry = await client.call_tool("assign", args)
                assert retry.structuredContent["id"] == created.structuredContent["id"]
            s.call(role, "/me/agents/" + grant["id"], "DELETE", status=204)
            assert (await client.call_tool("classes", {})).isError

    with local_school(s) as base:
        asyncio.run(check(base))


def test_live_grid_event(s):
    section = s.call("teacher", "/classes")["data"][0]["id"]
    root = "/classes/" + section
    item = s.call("teacher", "/items")["data"][0]
    task = s.call(
        "teacher",
        root + "/assignments",
        "POST",
        {"title": "Live", "wholeClass": True, "itemIds": [item["id"]]},
        201,
        key="live",
    )
    path = root + "/assignments/" + task["id"]
    with (
        local_school(s) as base,
        httpx.Client(trust_env=False, timeout=4) as client,
        client.stream(
            "GET",
            base + "/api/v1" + path + "/events",
            headers={"Authorization": "Bearer " + s.tokens["teacher"]},
        ) as response,
    ):
        assert response.status_code == 200
        lines = (line for line in response.iter_lines() if line.startswith("data:"))
        assert next(lines) == "data: ready"
        s.call("student", root + "/practice/" + task["id"] + "/signals", "POST", {"kind": "hidden"})
        assert next(lines) == "data: change"
        assert sum(row["departures"] for row in s.call("teacher", path + "/grid")["rows"]) == 1


def test_sign_in_body_limit(s):
    for content in (b"a" * 140000, iter([b"a" * 70000, b"b" * 70000])):
        request = s.client.post("/api/v1/auth/login", content=content)
        assert request.status_code == 413
        assert "no-store" in request.headers["cache-control"]
        assert "aaaa" not in request.text


def test_standalone_graph_is_repeatable(s):
    from openquizme import db
    from openquizme.graph import load_graph

    async def again():
        pool = await db.pool(s.url)
        try:
            async with pool.acquire() as conn:
                before = await conn.fetchval("SELECT count(*) FROM component_support")
                if os.getenv("OQ_TYPESCRIPT") == "1":
                    import subprocess
                    from pathlib import Path

                    await asyncio.to_thread(
                        subprocess.run,
                        ["node", "--import", "tsx", "src/install.ts", "graph"],
                        check=True,
                        cwd=Path(__file__).resolve().parents[1] / "school-ts",
                        env={**os.environ, "DATABASE_URL": s.url},
                    )
                else:
                    await load_graph(conn)
                assert before > 0 and before == await conn.fetchval(
                    "SELECT count(*) FROM component_support"
                )
        finally:
            await pool.close()

    asyncio.run(again())
