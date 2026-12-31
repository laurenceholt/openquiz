"""Run JS/API tests on an isolated PostgreSQL cluster with all hosted migrations."""

import os
import subprocess

from openquizme.tour import temporary_database

if __name__ == "__main__":
    with temporary_database() as url:
        subprocess.run(["npm", "test"], env={**os.environ, "OQ_TEST_URL": url}, check=True)
