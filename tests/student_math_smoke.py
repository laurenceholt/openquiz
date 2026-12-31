"""Optional headless check. Run as python -m tests.student_math_smoke from repo root.

No browser automation package, actual school data, database, external requests or
persistent browser profile. Serves only an in-memory allowlist to loopback.
"""

import base64
import html
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path

from PIL import Image

from openquizme.authoring import Question, render

TOUR = Path(__file__).resolve().parents[1] / "examples" / "tour"
NUMBER = {"forms": ["integer"], "unit": ""}
FRACTION = {"forms": ["fraction"], "unit": ""}
CHOICE = {"options": {"a": "1/4", "b": "1/2", "c": "3/4", "d": "5/4"}, "min": 1, "max": 1}


def question(stem, widget, rubric, config=NUMBER, kind="ShortAnswer"):
    q = Question(
        subject="Mathematics",
        grade="6",
        stem=stem,
        widgets=[widget],
        itemType=kind,
        config=config,
        rubric=rubric,
    )
    return {
        "id": widget["kind"],
        "itemType": q.itemType,
        "config": q.config.model_dump(exclude_none=True),
        "stem": q.stem,
        "layout": render(q),
    }


def fixtures():
    picture = BytesIO()
    Image.new("RGBA", (360, 180), "#b1c4d1").save(picture, "PNG")
    return [
        question(
            "How many miles did the red team travel on Friday?",
            {
                "kind": "table",
                "caption": "Team miles",
                "headers": ["Team", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
                "rows": [["Red", 2, "1/2", 4, 1, 3], ["Blue", 2, 4, 2, 3, 1]],
                "rowHeaders": True,
            },
            "3",
        ),
        question(
            "What number does P represent?",
            {
                "kind": "numberLine",
                "maximum": 1,
                "step": "1/4",
                "hideLabels": ["1/4"],
                "points": [{"value": "1/4", "label": "P"}],
            },
            ["a"],
            CHOICE,
            "MultipleChoice",
        ),
        question(
            r"The solid line is described by"
            r"\[y=\frac{1}{2}(x+2)+\frac{1}{2}x=\frac{x}{2}+1+\frac{x}{2}=\frac{x+x}{2}+1=x+1\]"
            r"For \(y=2\), write an equation giving the value of \(x\).",
            {
                "kind": "coordinatePlane",
                "lines": [{"slope": 1, "intercept": 1}, {"x": 3, "dashed": True}],
            },
            "x=1",
            {"input": "algebra", "mode": "equation", "variables": ["x"]},
        ),
        question(
            "Which pets got more than two votes?",
            {
                "kind": "barChart",
                "labels": ["Cats", "Dogs", "Fish"],
                "values": [6, 8, 2],
                "step": 2,
            },
            ["a", "b"],
            {"options": {"a": "Cats", "b": "Dogs", "c": "Fish"}, "min": 2, "max": 2},
            "MultipleResponse",
        ),
        question(
            "How many people were surveyed in all?",
            {
                "kind": "histogram",
                "minimum": 0,
                "binWidth": 1000,
                "counts": [2, 6, 8, 4, 1, 3, 5, 2, 1, 1],
                "xLabel": "Steps",
            },
            "33",
        ),
        question(
            "Write the shaded fraction.",
            {"kind": "areaModel", "rows": 3, "columns": 4, "shaded": 5},
            "5/12",
            FRACTION,
        ),
        question(
            "What fraction is shaded if each circle represents one whole?",
            {"kind": "fractionModel", "shape": "circle", "parts": 4, "wholes": 2, "shaded": 5},
            ["d"],
            CHOICE,
            "MultipleChoice",
        ),
        question(
            "Match the number of books to the number of readers.",
            {"kind": "dotPlot", "minimum": 0, "counts": [0, 1, 3, 2], "label": "Books read"},
            {"a": "three", "b": "two"},
            {
                "targets": {"a": "2 books", "b": "3 books"},
                "options": {"one": "1 reader", "two": "2 readers", "three": "3 readers"},
                "capacityPerTarget": 1,
                "reuse": False,
                "rowHeading": "Books",
            },
            "Matching",
        ),
        question(
            "Find the median.",
            {
                "kind": "boxPlot",
                "minimum": 0,
                "maximum": 10,
                "low": 1,
                "q1": 3,
                "median": 4,
                "q3": 7,
                "high": 10,
            },
            "4",
        ),
        question(
            "How many sides does the shape have?",
            {
                "kind": "image",
                "alt": "A rectangle.",
                "pngBase64": base64.b64encode(picture.getvalue()).decode("ascii"),
                "width": 360,
            },
            "4",
        ),
    ]


def shell():
    explicit = os.environ.get("OPENQUIZME_HEADLESS_SHELL") or shutil.which("chrome-headless-shell")
    if explicit:
        return explicit
    for cache in [
        Path.home() / "Library/Caches/ms-playwright",
        Path.home() / ".cache/ms-playwright",
    ]:
        found = sorted(cache.glob("chromium_headless_shell-*/*/chrome-headless-shell"))
        if found:
            return str(found[-1])
    raise SystemExit(
        "Set OPENQUIZME_HEADLESS_SHELL to an installed chrome-headless-shell executable."
    )


def static_files():
    code = Path(__file__).with_suffix(".mjs").read_bytes()
    harness = b"const questions = " + json.dumps(fixtures()).encode() + b";\n" + code
    page = (TOUR / "index.html").read_bytes().replace(b"/tour/tour.js", b"/smoke.js")
    import mimetypes

    assets = [
        "open-quiz-site.css",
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
    ]
    return {
        **{
            "/tour/" + name: (
                mimetypes.guess_type(name)[0] or "text/plain",
                (TOUR / name).read_bytes(),
            )
            for name in assets
        },
        "/": ("text/html", page),
        "/smoke.js": ("text/javascript", harness),
        "/tour/style.css": ("text/css", (TOUR / "style.css").read_bytes()),
        **{
            f"/tour/{s}.js": ("text/javascript", (TOUR / f"{s}.js").read_bytes())
            for s in ("content", "latex", "student", "player", "speech", "ui", "open-quiz-motion")
        },
    }


def run():
    browser = shell()
    files = static_files()

    class LocalPlayer(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path not in files:
                self.send_error(404)
                return
            kind, data = files[self.path]
            self.send_response(200)
            self.send_header("Content-Type", kind + "; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; connect-src 'none'; img-src 'self' data:; font-src 'self'",
            )
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    failed = False
    with ThreadingHTTPServer(("127.0.0.1", 0), LocalPlayer) as site:
        threading.Thread(target=site.serve_forever, daemon=True).start()
        try:
            for width in (320, 390, 768, 1200):
                with tempfile.TemporaryDirectory() as profile:
                    run = subprocess.run(
                        [
                            browser,
                            "--dump-dom",
                            "--disable-background-networking",
                            "--disable-extensions",
                            "--disable-gpu",
                            f"--user-data-dir={profile}",
                            f"--window-size={width},900",
                            "--virtual-time-budget=4000",
                            f"http://127.0.0.1:{site.server_port}/",
                        ],
                        timeout=60,
                        capture_output=True,
                        text=True,
                        check=True,
                    )
                result = re.search(r'<pre id="result">(.*?)</pre>', run.stdout, re.DOTALL)
                if not result:
                    raise SystemExit("Smoke page failed to initialize.\n" + run.stderr[-1000:])
                summary = json.loads(html.unescape(result[1]))
                print(width, summary)
                failed |= (
                    bool(summary["issues"]) or summary["width"] != width or summary["checked"] != 10
                )
        finally:
            site.shutdown()
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    run()
