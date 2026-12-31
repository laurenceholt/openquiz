"""Run HTTP assertions against an isolated TypeScript server with the same test school."""

import asyncio
import json
import os
import subprocess
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path

import httpx


class FixtureTransport(httpx.HTTPTransport):
    """Keep the browser-facing HTTPS origin for cookie handling. Only contact loopback."""

    def __init__(self, port, config):
        super().__init__(trust_env=False)
        self.port = port
        self.config = config
        self.lock = threading.Lock()
        self.last = {}

    def handle_request(self, request):
        url = request.url
        local = url.scheme == "http" and url.host == "127.0.0.1" and url.port == self.port
        if not local:
            assert url.scheme == "https" and url.host == "tool.example"
            request = httpx.Request(
                request.method,
                url.copy_with(scheme="http", host="127.0.0.1", port=self.port),
                headers=request.headers,
                content=request.read(),
                extensions=request.extensions,
            )
        # The fixtures set synthetic credentials after the service starts. Do not
        # copy a real provider or unrelated parent environment to the test child.
        config = {}
        for protocol, issuer, fields in [
            (
                "OIDC",
                "https://accounts.example.school",
                "ISSUER CLIENT_ID CLIENT_SECRET REDIRECT_URI",
            ),
            (
                "LTI",
                "https://platform.example",
                "SCHOOL_ID ISSUER CLIENT_ID DEPLOYMENT_ID AUTH_URL LAUNCH_URL PLAYER_URL JWKS",
            ),
        ]:
            prefix = f"OQ_{protocol}_"
            if os.getenv(prefix + "ISSUER") == issuer:
                for field in fields.split():
                    key = prefix + field
                    if key in os.environ:
                        config[key] = os.environ[key]
        with self.lock:
            if config != self.last:
                temp = self.config.with_suffix(".next")
                temp.write_text(json.dumps(config), encoding="utf-8")
                temp.replace(self.config)
                self.last = config
        return super().handle_request(request)


def _respond(server, client, failures):
    """The synthetic issuer lives in pytest. No network listener for the issuer."""
    for line in server.stdout:
        query = json.loads(line)
        try:
            result = asyncio.run(client.mock_oidc(query["url"], query["method"], query["body"]))
            answer = {"id": query["id"], "result": result}
        except (
            AssertionError,
            AttributeError,
            LookupError,
            RuntimeError,
            TypeError,
            ValueError,
        ) as exc:
            failures.append(exc)
            answer = {"id": query["id"], "error": True}
        server.stdin.write(json.dumps(answer) + "\n")
        server.stdin.flush()


@contextmanager
def node_client(url, web=False):
    cwd = Path(__file__).resolve().parents[1] / "school-ts"
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "TMPDIR", "LANG")}
    with tempfile.TemporaryDirectory(prefix="oq_fixture_") as folder:
        config = Path(folder) / "issuer.json"
        config.write_text("{}", encoding="utf-8")
        env.update(
            DATABASE_URL=url,
            OQ_TEST="1",
            OQ_API_ONLY="0" if web else "1",
            OQ_TEST_ISSUER_FILE=str(config),
        )
        with subprocess.Popen(
            ["node", "--import", "tsx", "../tests/ts_fixture.mts"],
            cwd=cwd,
            stdout=subprocess.PIPE,
            stdin=subprocess.PIPE,
            env=env,
            text=True,
        ) as server:
            failures = []
            thread = None
            try:
                port = int(server.stdout.readline())
                with httpx.Client(
                    base_url=f"http://127.0.0.1:{port}",
                    trust_env=False,
                    timeout=12,
                    transport=FixtureTransport(port, config),
                ) as client:
                    thread = threading.Thread(
                        target=_respond, args=(server, client, failures), daemon=True
                    )
                    thread.start()
                    yield client
            finally:
                server.terminate()
                server.wait(timeout=10)
                if thread:
                    thread.join(timeout=5)
                if failures:
                    raise failures[0]
