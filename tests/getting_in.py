"""Run after the school build with python -m tests.getting_in. No external services."""

import argparse
import os
import subprocess

from openquizme.tour import temporary_database
from tests.student_math_smoke import shell

if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument(
        "--codex", action="store_true", help="Use the installed Codex client in an isolated profile"
    )
    case = "connector" if args.parse_args().codex else "getting-in"
    with temporary_database() as url:
        subprocess.run(
            ["node", "--import", "tsx", f"tests/{case}.mts"],
            cwd="school-ts",
            check=True,
            env={
                **{
                    k: os.environ[k]
                    for k in ("PATH", "HOME", "TMPDIR", "OPENQUIZME_TEST_WEBKIT")
                    if k in os.environ
                },
                "OPENQUIZME_TEST_DATABASE_URL": url,
                "OPENQUIZME_HEADLESS_SHELL": shell(),
            },
        )
