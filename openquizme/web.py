"""Optional school player and staff grid. No demo credentials or access to fixture endpoints."""

from fastapi import HTTPException
from fastapi.responses import FileResponse, HTMLResponse

from .db import ROOT
from .main import create_app

ASSETS = ROOT / "examples" / "tour"
FILES = {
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
    "phone.js",
    "ui.js",
    "admin.js",
    "teacher.js",
    "student.js",
    "grid.js",
    "player.js",
    "speech.js",
    "compose.js",
    "coach.js",
    "content.js",
    "latex.js",
    "transport.js",
}


def school_app(url=None):
    api = create_app(url)

    @api.middleware("http")
    async def private(request, call_next):
        result = await call_next(request)
        result.headers.update(
            {
                "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
                "Referrer-Policy": "no-referrer",
                "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
            }
        )
        return result

    @api.get("/", include_in_schema=False)
    async def login():
        page = (ASSETS / "index.html").read_text()
        return HTMLResponse(
            page.replace("Switch demo role", "Account controls")
            .replace("Local demo", "School edition")
            .replace("Local build", "")
            .replace("Reset school", "")
        )

    @api.get("/tour/{file}", include_in_schema=False)
    async def asset(file: str):
        if file not in FILES:
            raise HTTPException(404)
        return FileResponse(ASSETS / ("school.js" if file == "transport.js" else file))

    return api


app = school_app()
