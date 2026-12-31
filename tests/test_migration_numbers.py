import asyncio
import os
import shutil
import subprocess

import pytest

from openquizme import db


def test_migrations_check_duplicate_numbers_before_any_sql(tmp_path, monkeypatch):
    directory = tmp_path / "migrations"
    directory.mkdir()
    for name in ("032_finish.sql", "0032_other.sql"):
        (directory / name).write_text("SELECT 1;")
    monkeypatch.setattr(db, "ROOT", tmp_path)
    with pytest.raises(
        RuntimeError, match=r"Duplicate migration number 32.*0032_other.*032_finish"
    ):
        asyncio.run(db.migrate(None))


@pytest.mark.skipif(os.getenv("OQ_TYPESCRIPT") != "1", reason="School setup command")
def test_school_setup_shows_only_duplicate_details(tmp_path, s):
    """Run the package script in an isolated checkout with its own migrations."""
    source = db.ROOT / "school-ts"
    school = tmp_path / "school-ts"
    school.mkdir()
    shutil.copy(source / "package.json", school)
    shutil.copytree(source / "src", school / "src")
    (school / "node_modules").symlink_to(source / "node_modules", target_is_directory=True)
    (tmp_path / "docs").symlink_to(db.ROOT / "docs", target_is_directory=True)
    updates = tmp_path / "migrations"
    updates.mkdir()

    def setup(url):
        result = subprocess.run(
            ["npm", "run", "setup", "--", "migrate"],
            check=False,
            cwd=school,
            env={**os.environ, "DATABASE_URL": url},
            capture_output=True,
            text=True,
            timeout=25,
        )
        assert result.returncode != 0
        output = result.stdout + result.stderr
        if url in output:
            pytest.fail("Setup exposed a private connection setting", pytrace=False)
        return output

    for name in ("032_finish.sql", "032_finish 2.sql"):
        (updates / name).write_text("SELECT 1;")
    output = setup(s.url)
    assert "Duplicate migration number 32" in output
    assert "032_finish.sql" in output and "032_finish 2.sql" in output
    assert "Check PostgreSQL" not in output
    (updates / "032_finish 2.sql").rename(updates / "0032_other.sql")
    padded = setup(s.url)
    assert "Duplicate migration number 32" in padded
    assert "0032_other.sql" in padded and "032_finish.sql" in padded
    # A driver or database exception must never be printed as an operator message.
    assert "Check PostgreSQL" in setup("invalid-private-location")
    (updates / "0032_other.sql").rename(updates / "901_broken.sql")
    (updates / "901_broken.sql").write_text(
        "DO $$ BEGIN RAISE EXCEPTION 'Duplicate migration number 32 private database detail'; END $$;"
    )
    failure = setup(s.url)
    assert "Check PostgreSQL" in failure
    assert "private database detail" not in failure
