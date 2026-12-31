import os
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import (
    access_routes,
    assignments,
    authoring,
    bank,
    case,
    classroom,
    db,
    directory,
    lti,
    math_api,
    practice,
    reports,
)
from .contract import agent_schema
from .models import Error

DESCRIPTION = """Open Quiz v1 • PostgreSQL foundation

School administrators set teacher class membership. A teacher and each agent they personally
connect have the same student, assignment, reporting and item-bank capabilities. The
school's active roster is checked on every call. Only humans approve their own agent connections. Admin agents can manage rosters and classes.

Use the installation's base URL and a bearer credential. Never put credentials in URLs.
Pass the previous nextCursor as cursor with the same filters. A null nextCursor ends the list.
Times are timezone-aware, start inclusive and until exclusive. Assignment creation requires
Idempotency-Key. Responses use submissionId for retries. Search installed banks by state, grade and standard. Preview follow-up practice on a completed assignment before sending a linked assignment to one learner.
"""


class RequestLimit:
    """Bound uploads before parsing. Also count requests without a Content-Length."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] not in {"POST", "PUT", "PATCH", "DELETE"}:
            return await self.app(scope, receive, send)
        path = scope["path"]
        imports = (
            "/api/v1/admin/imports/",
            "/api/v1/standards/case/import",
            "/api/v1/collections/import",
        )
        limit = (24 if path.startswith(imports) else 2) * 1024 * 1024
        if path.startswith(("/api/v1/auth/", "/api/v1/lti/")):
            limit = 128 * 1024
        length = dict(scope["headers"]).get(b"content-length", b"0")
        reject = not length.isdigit() or len(length) > 12 or int(length) > limit
        data = bytearray()
        while not reject:
            part = await receive()
            if part["type"] == "http.disconnect":
                return
            chunk = part.get("body", b"")
            if len(data) + len(chunk) > limit:
                reject = True
                break
            data.extend(chunk)
            if not part.get("more_body"):
                break
        if reject:
            return await JSONResponse(
                {"detail": "Request too large. Split the import into smaller parts."},
                status_code=413,
            )(scope, receive, send)

        async def bounded():
            nonlocal data
            if data is None:
                return await receive()
            body = bytes(data)
            data = None
            return {"type": "http.request", "body": body, "more_body": False}

        return await self.app(scope, bounded, send)


def create_app(url=None):
    @asynccontextmanager
    async def lifespan(app):
        app.state.database_url = url or os.environ["DATABASE_URL"]
        app.state.pool = await db.pool(url)
        try:
            yield
        finally:
            await app.state.pool.close()

    api = FastAPI(
        generate_unique_id_function=lambda route: route.name,
        title="Open Quiz",
        version="0.2.0",
        description=DESCRIPTION,
        lifespan=lifespan,
        openapi_url="/api/v1/openapi.json",
        docs_url=None,
        redoc_url=None,
        license_info={"name": "Zero-Clause BSD", "identifier": "0BSD"},
    )

    @api.get("/api/v1/agent-openapi.json", include_in_schema=False)
    async def agent_tools():
        return agent_schema(api.openapi())

    @api.get("/api/v1/admin-agent-openapi.json", include_in_schema=False)
    async def admin_agent_tools():
        return agent_schema(api.openapi(), "admin")

    api.add_middleware(RequestLimit)

    @api.middleware("http")
    async def metadata(request: Request, call_next):
        request.state.request_id = uuid4()
        response = await call_next(request)
        response.headers["X-Request-ID"] = str(request.state.request_id)
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @api.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        # Never echo authorization headers, credentials or student response bodies.
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid request. Check the field types and required values."},
        )

    for router in [
        case.router,
        lti.router,
        math_api.router,
        classroom.router,
        directory.router,
        authoring.router,
        access_routes.router,
        bank.router,
        assignments.router,
        reports.router,
        practice.router,
    ]:
        api.include_router(
            router,
            prefix="/api/v1",
            responses={
                401: {"model": Error, "description": "Missing, expired or revoked credential"},
                403: {
                    "model": Error,
                    "description": "Role or principal cannot perform this action",
                },
                404: {
                    "model": Error,
                    "description": "Missing or outside the current class or school",
                },
                409: {
                    "model": Error,
                    "description": "Conflicting retry, empty roster or stale version",
                },
                422: {"model": Error, "description": "Invalid input. No change made."},
            },
        )
    return api


app = create_app()
