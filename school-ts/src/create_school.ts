import { type DB, hash_secret } from "./core.ts";

export class SchoolInputError extends Error {}

// Both installation paths use the same validation and password hashing.
// The caller owns the transaction and decides whether a new school is allowed.
export async function createSchool(db: DB, config: Record<string, unknown>) {
  const { school, schoolCode, username, name, password } = config;
  if (
    ![schoolCode, username].every(
      (v) => typeof v === "string" && /^[a-z0-9][a-z0-9_.@-]{0,63}$/.test(v),
    ) ||
    ![school, name].every(
      (v) => typeof v === "string" && v.trim() && v.length <= 120,
    ) ||
    typeof password !== "string" ||
    password.length < 15 ||
    password.length > 256
  )
    throw new SchoolInputError("Check school configuration");
  const [salt, hash] = await hash_secret(password);
  const id = await db.fetchval(
    "INSERT INTO organization(name,login_code) VALUES($1,$2) RETURNING id",
    school,
    schoolCode,
  );
  const admin = await db.fetchval(
    "INSERT INTO person(school_id,display_name,role) VALUES($1,$2,'admin') RETURNING id",
    id,
    name,
  );
  await db.execute(
    "INSERT INTO local_account(school_id,person_id,username,salt,secret_hash) VALUES($1,$2,$3,$4,$5)",
    id,
    admin,
    username,
    salt,
    hash,
  );
}
