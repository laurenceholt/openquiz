"""Local installer command for creating schools and their first administrator."""

import argparse
import asyncio
import getpass
import sys
from uuid import UUID

import asyncpg
from pydantic import SecretStr, ValidationError

from . import db
from .local_identity import Login, hash_secret
from .models import Title


class SchoolExists(ValueError):
    pass


class Bootstrap(Login):
    name: Title
    school: Title


async def bootstrap(conn, cmd: Bootstrap) -> UUID:
    salt, hashed = await hash_secret(cmd.password.get_secret_value())
    async with conn.transaction():
        school = await conn.fetchval(
            """INSERT INTO organization (name,login_code) VALUES ($1,$2)
               ON CONFLICT(login_code) DO NOTHING RETURNING id""",
            cmd.school,
            cmd.schoolCode,
        )
        if not school:
            raise SchoolExists("That school code is already in use. No records created.")
        admin = await conn.fetchval(
            """INSERT INTO person (school_id,display_name,role) VALUES($1,$2,'admin') RETURNING id""",
            school,
            cmd.name,
        )
        await conn.execute(
            """INSERT INTO local_account (school_id,person_id,username,salt,secret_hash)
                           VALUES($1,$2,$3,$4,$5)""",
            school,
            admin,
            cmd.username,
            salt,
            hashed,
        )
    return school


async def install(cmd: Bootstrap):
    pool = await db.pool()
    try:
        async with pool.acquire() as conn:
            await db.migrate(conn)
            return await bootstrap(conn, cmd)
    finally:
        await pool.close()


def main():
    cli = argparse.ArgumentParser(description="Create a school and its first local administrator.")
    for arg in ("school", "code", "name", "username"):
        cli.add_argument("--" + arg, required=True)
    args = cli.parse_args()
    if not sys.stdin.isatty():
        cli.error("Run from an interactive terminal so your password can be read privately.")
    password = getpass.getpass("Administrator password (15–256 characters): ")
    if password != getpass.getpass("Enter it again: "):
        cli.error("Those passwords differ.")
    try:
        cmd = Bootstrap(
            school=args.school,
            schoolCode=args.code,
            name=args.name,
            username=args.username,
            password=SecretStr(password),
        )
    except ValidationError:
        cli.error("Check the names, login code, username and password length.")
    try:
        school = asyncio.run(install(cmd))
    except (ValueError, asyncpg.PostgresError, KeyError) as error:
        if isinstance(error, SchoolExists):
            cli.error(str(error))
        cli.error("Could not install the school. Check DATABASE_URL and migration status.")
    print(f"School created ({school}). Sign in with school code {cmd.schoolCode}.")


if __name__ == "__main__":
    main()
