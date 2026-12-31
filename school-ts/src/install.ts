// Operator-only. This is never imported by the web server.
import { invite } from "./onboarding.ts";
import { DuplicateMigrationError, migrationFiles } from "./migrations.mjs";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { database, digest, hash_secret, DB } from "./core.ts";

const directory = new URL("../../migrations/", import.meta.url);
export async function migrate(db: DB, migrations = directory) {
  const files = await migrationFiles(migrations);
  await db.execute("SELECT pg_advisory_xact_lock(746221956)");
  await db.execute(
    "CREATE TABLE IF NOT EXISTS oq_migrations(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz DEFAULT now())",
  );
  for (const name of files) {
    const sql = await readFile(new URL(name, migrations), "utf8");
    const checksum = digest(sql).toString("hex");
    const previous = await db.fetchval(
      "SELECT checksum FROM oq_migrations WHERE name=$1",
      name,
    );
    if (previous && previous !== checksum)
      throw Error("Applied migration changed: " + name);
    if (!previous) {
      await db.client.query(sql);
      await db.execute(
        "INSERT INTO oq_migrations(name,checksum) VALUES($1,$2)",
        name,
        checksum,
      );
    }
  }
}
export async function installGraph(db: DB) {
  const g = JSON.parse(
    await readFile(
      new URL("../../examples/standards.json", import.meta.url),
      "utf8",
    ),
  );
  const components = JSON.parse(
    await readFile(
      new URL("../../examples/components.json", import.meta.url),
      "utf8",
    ),
  );
  if (g.release !== components.release)
    throw Error("Reference releases differ");
  await db.execute("SELECT pg_advisory_xact_lock(746221958)");
  for (const [id, v] of Object.entries<any>(g.frameworks))
    await db.execute(
      "INSERT INTO competency_framework VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      g.release,
      id,
      v.subject,
      v.jurisdiction,
      v.title,
    );
  for (const [id, v] of Object.entries<any>(g.standards))
    await db.execute(
      "INSERT INTO competency_definition VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
      g.release,
      id,
      v.framework,
      v.code,
      v.statement,
      v.attribution,
      v.license,
    );
  for (const link of g.links)
    await db.execute(
      "INSERT INTO standard_link VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      g.release,
      ...link,
    );
  for (const v of components.components) {
    const ids = v.supports.filter((id: string) =>
      Object.hasOwn(g.standards, id),
    );
    if (!ids.length) continue;
    await db.execute(
      "INSERT INTO learning_component VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      g.release,
      v.id,
      v.description,
      v.attribution,
      v.license,
    );
    for (const id of ids)
      await db.execute(
        "INSERT INTO component_support VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        g.release,
        v.id,
        id,
      );
  }
}
async function bootstrap(db: DB) {
  const config = process.env.OQ_BOOTSTRAP_FILE;
  if (!config)
    throw Error("Set OQ_BOOTSTRAP_FILE to the path of a private JSON file");
  const { school, schoolCode, username, name, password } = JSON.parse(
    await readFile(config, "utf8"),
  );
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
    throw Error("Check school configuration");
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
// Operator-only recovery for an existing local administrator. Do not
// provision an account or promote a teacher through this command.
async function recover(db: DB) {
  const { schoolCode, username, password } = JSON.parse(
    await readFile(process.env.OQ_BOOTSTRAP_FILE!, "utf8"),
  );
  if (
    typeof password !== "string" ||
    password.length < 15 ||
    password.length > 256
  )
    throw Error("Invalid password");
  const id = await db.fetchval(
    `SELECT l.person_id FROM local_account l JOIN person p ON p.id=l.person_id
    JOIN organization o ON o.id=p.school_id WHERE p.role='admin' AND p.active
    AND o.login_code=$1 AND l.username=$2 AND l.secret_hash IS NOT NULL FOR UPDATE OF p,l`,
    schoolCode,
    username,
  );
  if (!id) throw Error("No active administrator");
  const [salt, hash] = await hash_secret(password);
  await db.execute(
    "UPDATE local_account SET salt=$2,secret_hash=$3,failures=0,locked_until=NULL,recovery_hash=NULL,recovery_until=NULL,activation_hash=NULL,activation_until=NULL WHERE person_id=$1",
    id,
    salt,
    hash,
  );
  await db.execute(
    "UPDATE credential SET revoked_at=now() WHERE person_id=$1 AND revoked_at IS NULL",
    id,
  );
}
async function run() {
  const pool = database(process.env.DATABASE_URL!);
  const client = await pool.connect();
  try {
    const commands: Record<string, (db: DB) => Promise<void>> = {
      migrate,
      graph: installGraph,
      bootstrap,
      recover,
      invite,
    };
    const cmd = process.argv[2];
    if (!Object.hasOwn(commands, cmd))
      throw Error("Choose migrate, graph, bootstrap, recover or invite");
    await client.query("BEGIN");
    await commands[cmd](new DB(client));
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  run().catch((error) => {
    console.error(
      error instanceof DuplicateMigrationError
        ? error.message
        : "Check PostgreSQL, migration history and private installation configuration.",
    );
    process.exitCode = 1;
  });
