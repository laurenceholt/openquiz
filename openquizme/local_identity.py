"""Human sign-in and single class student sessions. Keep secrets out of audit logs."""

import asyncio
import hashlib
import secrets
import unicodedata
from threading import BoundedSemaphore
from typing import Annotated, Literal, get_args
from uuid import UUID

import asyncpg
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import AwareDatetime, Field, SecretStr, StringConstraints, model_validator

from .auth import Actor, digest, issue, missing
from .models import Strict

router = APIRouter(tags=["Human sign-in"])
AccountName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        to_lower=True,
        min_length=1,
        max_length=64,
        pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$",
    ),
]
Icon = Literal[
    "sun",
    "moon",
    "star",
    "cat",
    "dog",
    "fish",
    "apple",
    "tree",
    "bus",
    "ball",
    "house",
    "book",
    "flower",
    "bird",
    "shoe",
    "key",
]
Icons = Annotated[list[Icon], Field(min_length=4, max_length=4)]
Pin = Annotated[str, Field(pattern=r"^[0-9]{6}$")]
Password = Annotated[SecretStr, Field(min_length=15, max_length=256)]
_CODE_SYMBOLS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
_workers = BoundedSemaphore(2)


class Login(Strict):
    schoolCode: AccountName
    username: AccountName
    password: Password


class PasswordChange(Login):
    newPassword: Password

    @model_validator(mode="after")
    def changed(self):
        if self.newPassword == self.password:
            raise ValueError("Choose a different password")
        return self


class Activate(Strict):
    activationCode: SecretStr = Field(min_length=32, max_length=128)
    password: Password


class Join(Strict):
    joinCode: Annotated[
        str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[a-zA-Z2-9]{8}$")
    ]
    pin: Pin | None = None
    icons: Icons | None = None

    @model_validator(mode="after")
    def one_method(self):
        if (self.pin is None) == (self.icons is None):
            raise ValueError("Provide a six-digit PIN or a sequence of four icons")
        return self

    def secret(self):
        return self.pin if self.pin is not None else "/".join(self.icons)


class Session(Strict):
    token: str
    expiresAt: AwareDatetime
    schoolId: UUID
    personId: UUID
    displayName: str
    role: Literal["admin", "teacher", "student"]
    classId: UUID | None


class StaffName(Strict):
    username: AccountName


class Invitation(StaffName):
    activationCode: str
    schoolCode: str
    expiresAt: AwareDatetime


class CardMode(Strict):
    mode: Literal["pin", "icons"]


class Card(Strict):
    classId: UUID
    learnerId: UUID
    joinCode: str
    expiresAt: AwareDatetime
    pin: Pin | None
    icons: Icons | None


def _derive(secret, salt):
    # Scrypt parameters from OWASP's 32 MiB configuration. Bound concurrent
    # memory use, and never block the async server while hashing.
    with _workers:
        return hashlib.scrypt(
            unicodedata.normalize("NFC", secret).encode(),
            salt=salt,
            n=2**15,
            r=8,
            p=3,
            dklen=32,
            maxmem=64 * 1024 * 1024,
        )


async def hash_secret(secret, salt=None):
    salt = salt or secrets.token_bytes(16)
    return salt, await asyncio.to_thread(_derive, secret, salt)


async def check_rate(request, conn):
    # Use the actual socket peer. Untrusted forwarding headers must not select a bucket.
    # Per-person limits are applied separately below. Share the coarse network limit
    # across a NAT classroom, including failures for unknown codes.
    host = request.client.host if request.client else "local"
    await conn.execute("DELETE FROM login_throttle WHERE expires_at <= now()")
    count = await conn.fetchval(
        """INSERT INTO login_throttle(network_hash,attempts,expires_at)
        VALUES($1,1,now()+interval '1 minute')
        ON CONFLICT(network_hash) DO UPDATE SET attempts=login_throttle.attempts+1
        RETURNING attempts""",
        digest(host),
    )
    if count > 240:
        raise HTTPException(
            429, "Too many sign-in requests. Try again shortly.", headers={"Retry-After": "60"}
        )


async def session(conn, request, record, action):
    cls = record["class_id"]
    login = await issue(
        conn, record["school_id"], record["person_id"], 2 if record["role"] == "student" else 8
    )
    until = login["expiresAt"]
    if cls:
        until = await conn.fetchval(
            """UPDATE credential SET bound_class_id=$2,
            expires_at=least(expires_at,$3) WHERE id=$1 RETURNING expires_at""",
            login["id"],
            cls,
            record["valid_until"],
        )
    await conn.execute(
        """INSERT INTO audit_event(request_id,school_id,credential_id,
            class_id,action,outcome) VALUES($1,$2,$3,$4,$5,200)""",
        request.state.request_id,
        record["school_id"],
        login["id"],
        cls,
        action,
    )
    return Session(
        token=login["token"],
        expiresAt=until,
        schoolId=record["school_id"],
        personId=record["person_id"],
        displayName=record["display_name"],
        role=record["role"],
        classId=cls,
    )


async def authenticate(request, cmd: Join | Login | PasswordChange):
    card = isinstance(cmd, Join)
    async with request.app.state.pool.acquire() as conn:
        await check_rate(request, conn)
        async with conn.transaction():
            if card:
                record = await conn.fetchrow(
                    """SELECT l.*,p.display_name,
                    coalesce(l.locked_until>now(),false) AS locked
                    FROM learner_card l JOIN person p ON p.id=l.person_id
                    JOIN organization_person_role m ON m.class_id=l.class_id AND m.person_id=p.id
                    WHERE l.code_hash=$1 AND l.valid_until>now() AND p.active AND m.active
                    AND p.role='student' FOR SHARE OF p,m FOR UPDATE OF l""",
                    digest(cmd.joinCode),
                )
                secret = cmd.secret()
            else:
                record = await conn.fetchrow(
                    """SELECT l.*,p.display_name,p.role,NULL::uuid class_id,
                    coalesce(l.locked_until>now(),false) AS locked
                    FROM local_account l JOIN person p ON p.id=l.person_id
                    JOIN organization o ON o.id=l.school_id WHERE o.login_code=$1 AND l.username=$2
                    AND l.secret_hash IS NOT NULL AND p.active AND p.role IN ('teacher','admin')
                    FOR SHARE OF p FOR UPDATE OF l""",
                    cmd.schoolCode,
                    cmd.username,
                )
                secret = cmd.password.get_secret_value()
            # Unknown and locked identifiers get the same outward failure and work factor.
            _, candidate = await hash_secret(secret, record["salt"] if record else None)
            if record and not record["locked"]:
                valid = secrets.compare_digest(record["secret_hash"], candidate)
                if card:
                    update = """UPDATE learner_card SET failures=$2,locked_until=
                        CASE WHEN $2::int>=5 THEN now()+interval '15 minutes' END WHERE code_hash=$1"""
                    key = record["code_hash"]
                else:
                    update = """UPDATE local_account SET failures=$2,locked_until=
                        CASE WHEN $2::int>=5 THEN now()+interval '15 minutes' END WHERE person_id=$1"""
                    key = record["person_id"]
                fails = 0 if record["locked_until"] else record["failures"]
                await conn.execute(update, key, 0 if valid else fails + 1)
                if valid and isinstance(cmd, PasswordChange):
                    salt, hashed = await hash_secret(cmd.newPassword.get_secret_value())
                    await conn.execute(
                        "UPDATE local_account SET salt=$2,secret_hash=$3 WHERE person_id=$1",
                        key,
                        salt,
                        hashed,
                    )
                    await revoke(conn, key)
                    return await session(conn, request, record, "password_changed")
                if valid:
                    return await session(
                        conn, request, record, "card_sign_in" if card else "staff_sign_in"
                    )
        # Count invalid attempts even though no session was issued.
        raise HTTPException(401, "Sign-in unsuccessful. Check the details or try again later.")


@router.post("/auth/login")
async def staff_login(request: Request, cmd: Login) -> Session:
    """Sign in with a local school staff account. Credentials expire after eight hours."""
    return await authenticate(request, cmd)


@router.post("/auth/password")
async def change_password(request: Request, cmd: PasswordChange) -> Session:
    """Verify a staff password, rotate it and revoke all previous sessions and agents."""
    return await authenticate(request, cmd)


@router.post("/auth/join")
async def learner_login(request: Request, cmd: Join) -> Session:
    """Use a personal join code and six digits or four icons. Access is limited to this class."""
    return await authenticate(request, cmd)


@router.post("/auth/logout", status_code=204)
async def logout(a: Actor) -> Response:
    """End only this session. A shared browser must also discard the token."""
    await a.db.execute("UPDATE credential SET revoked_at=now() WHERE id=$1", a.credential)
    return Response(status_code=204)


async def revoke(db, person, cls=None):
    await db.execute(
        """UPDATE credential SET revoked_at=now() WHERE person_id=$1
        AND revoked_at IS NULL AND ($2::uuid IS NULL OR bound_class_id=$2)""",
        person,
        cls,
    )


@router.post("/admin/people/{personId}/activation")
async def reset_staff(a: Actor, personId: UUID, cmd: StaffName) -> Invitation:
    """A human administrator issues a one-day activation or reset for an active teacher."""
    a.require("admin", personal=True)
    a.resource = personId
    school = await a.db.fetchrow(
        """SELECT o.login_code FROM person p
        JOIN organization o ON p.school_id=o.id WHERE p.school_id=$1 AND p.id=$2
        AND p.role='teacher' AND p.active FOR UPDATE OF p""",
        a.school,
        personId,
    )
    if not school:
        raise missing()
    if not school["login_code"]:
        raise HTTPException(409, "Configure a school code before issuing staff invitations")
    code = secrets.token_urlsafe(32)
    try:
        until = await a.db.fetchval(
            """INSERT INTO local_account(school_id,person_id,username,
            activation_hash,activation_until) VALUES($1,$2,$3,$4,now()+interval '1 day')
            ON CONFLICT(person_id) DO UPDATE SET username=$3,salt=NULL,secret_hash=NULL,
            activation_hash=$4,activation_until=excluded.activation_until,failures=0,locked_until=NULL
            RETURNING activation_until""",
            a.school,
            personId,
            cmd.username,
            digest(code),
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "Username already in use") from None
    await revoke(a.db, personId)
    return Invitation(
        schoolCode=school["login_code"], username=cmd.username, activationCode=code, expiresAt=until
    )


@router.post("/auth/activate")
async def activate_staff(request: Request, cmd: Activate) -> Session:
    """Exchange a one-use invitation and set a staff password. Sign in immediately."""
    async with request.app.state.pool.acquire() as conn:
        await check_rate(request, conn)
        async with conn.transaction():
            row = await conn.fetchrow(
                """SELECT l.school_id,l.person_id,p.role,p.display_name,
                NULL::uuid class_id FROM local_account l JOIN person p ON p.id=l.person_id
                WHERE l.activation_hash=$1 AND l.activation_until>now() AND p.active AND p.role='teacher'
                FOR SHARE OF p FOR UPDATE OF l""",
                digest(cmd.activationCode.get_secret_value()),
            )
            if not row:
                raise HTTPException(401, "Activation code unavailable or expired")
            salt, hashed = await hash_secret(cmd.password.get_secret_value())
            await conn.execute(
                """UPDATE local_account SET salt=$2,secret_hash=$3,
                activation_hash=NULL,activation_until=NULL WHERE person_id=$1""",
                row["person_id"],
                salt,
                hashed,
            )
            return await session(conn, request, row, "activate_staff")


@router.post("/classes/{classId}/learners/{learnerId}/card")
async def issue_card(a: Actor, classId: UUID, learnerId: UUID, cmd: CardMode) -> Card:
    """A personal teacher or administrator replaces this learner's class-specific sign-in card."""
    if a.agent is not None or a.role not in ("teacher", "admin"):
        raise HTTPException(
            403, "Only a signed-in teacher or administrator can issue student cards"
        )
    await a.require_student(classId, learnerId)
    a.resource = learnerId
    code = "".join(secrets.choice(_CODE_SYMBOLS) for _ in range(8))
    pin = f"{secrets.randbelow(1000000):06d}" if cmd.mode == "pin" else None
    icons = [secrets.choice(get_args(Icon)) for _ in range(4)] if cmd.mode == "icons" else None
    salt, hashed = await hash_secret(pin if pin is not None else "/".join(icons))
    try:
        until = await a.db.fetchval(
            """INSERT INTO learner_card(school_id,class_id,person_id,
                code_hash,salt,secret_hash,mode,valid_until)
            VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '30 days')
            ON CONFLICT(class_id,person_id) DO UPDATE SET code_hash=$4,salt=$5,secret_hash=$6,
            mode=$7,valid_until=excluded.valid_until,failures=0,locked_until=NULL
            RETURNING valid_until""",
            a.school,
            classId,
            learnerId,
            digest(code),
            salt,
            hashed,
            cmd.mode,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "Card issuance conflict. Try issuing again.") from None
    await revoke(a.db, learnerId, classId)
    return Card(
        classId=classId, learnerId=learnerId, joinCode=code, icons=icons, pin=pin, expiresAt=until
    )
