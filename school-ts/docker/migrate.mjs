// This one-shot process is the only school container with the owner key.
import { readFile } from "node:fs/promises";
import { database, DB } from "../src/core.ts";
import { installGraph, migrate } from "../src/install.ts";

async function install() {
  const owner = await readFile("/owner/key", "utf8");
  const password = await readFile("/app/key", "utf8");
  if (![owner, password].every((key) => /^[0-9a-f]{64}$/.test(key)))
    throw Error();
  const pool = database(`postgresql://postgres:${owner}@postgres/openquiz`);
  const client = await pool.connect();
  try {
    const db = new DB(client);
    await db.execute("BEGIN");
    await db.execute("SELECT pg_advisory_xact_lock(746221956)");
    await db.execute(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'oq_owner') THEN
          CREATE ROLE oq_owner NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'oq_web') THEN
          CREATE ROLE oq_web LOGIN;
        END IF;
      END $$;
      GRANT CREATE, USAGE ON SCHEMA public TO oq_owner;
    `);
    await db.execute(
      "SELECT set_config('oq.install_password', $1, true)",
      password,
    );
    await db.execute(`
      DO $$ BEGIN
        EXECUTE format('ALTER ROLE oq_web PASSWORD %L',current_setting('oq.install_password'));
      END $$;
      SET LOCAL ROLE oq_owner;
    `);
    await migrate(db);
    await installGraph(db);
    await db.execute(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO oq_web;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO oq_web;
      REVOKE ALL ON oq_migrations FROM oq_web;
    `);
    await db.execute("COMMIT");
    console.log("Open Quiz database ready.");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}
install().catch((e) => {
  console.error(
    "Database setup failed. Check the database volumes and migration history.",
    /^[A-Z0-9]{5}$/.test(e.code) ? e.code : "",
  );
  process.exitCode = 1;
});
