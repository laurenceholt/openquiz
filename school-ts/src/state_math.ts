import { gunzipSync } from "node:zlib";
import { type Context, fail } from "./core.ts";
import { endpoint } from "./onboarding.ts";
import catalog from "./math-standards.json" with { type: "json" };

const { release, states, source } = catalog;
const choices = Object.entries(states).map(
  ([state, { name, title, count, license, attribution }]) => ({
    state,
    name,
    title,
    count,
    license,
    attribution,
  }),
);
export const stateMathPaths = {
  "/api/v1/admin/math-standards": {
    get: endpoint(
      "math_frameworks",
      "List available state mathematics standards and the school's choice",
      null,
    ),
    put: endpoint(
      "install_math_framework",
      "Install one state mathematics framework, retaining past alignments",
      { state: { type: "string", enum: Object.keys(states) } },
    ),
  },
};

export async function stateMath({ a, db, op, cmd }: Context) {
  a.require("admin");
  if (op === "math_frameworks") {
    const selected = await db.fetchval(
      "SELECT state FROM school_math_framework WHERE school_id=$1",
      a.school,
    );
    return { selected, release, source, data: choices };
  }
  const state = cmd.state as keyof typeof states;
  const frame = states[state];
  a.resource = frame.id;
  const raw = gunzipSync(Buffer.from(frame.records, "base64")).toString("utf8");
  await db.execute("SELECT pg_advisory_xact_lock(746221958)");
  await db.execute(
    `INSERT INTO competency_framework(release,id,subject,jurisdiction,title)
    VALUES($1,$2,'Mathematics',$3,$4) ON CONFLICT DO NOTHING`,
    release,
    frame.id,
    frame.name,
    frame.title,
  );
  // A few IDs already have abbreviated example statements. Replace those
  // summaries with the source wording, never reassign existing IDs.
  await db.execute(
    `INSERT INTO competency_definition AS d(release,id,framework_id,code,statement,attribution,license)
    SELECT $1,(v->>0)::uuid,$2,coalesce(nullif(v->>1,''),v->>0),v->>2,v->>3,v->>4
    FROM jsonb_array_elements($3::jsonb) v
    ON CONFLICT (release,id) DO UPDATE SET statement=excluded.statement,attribution=excluded.attribution,license=excluded.license
    WHERE d.framework_id=excluded.framework_id AND (d.statement,d.attribution,d.license) IS DISTINCT FROM
      (excluded.statement,excluded.attribution,excluded.license)`,
    release,
    frame.id,
    raw,
  );
  const installed = await db.fetchval(
    `SELECT count(*) FROM competency_definition d JOIN jsonb_array_elements($3::jsonb) v
    ON d.id=(v->>0)::uuid WHERE release=$1 AND framework_id=$2`,
    release,
    frame.id,
    raw,
  );
  if (installed !== frame.count)
    fail(409, "This framework conflicts with installed standards.");
  await db.execute(
    `INSERT INTO school_math_framework(school_id,state,release,framework_id,source) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(school_id) DO UPDATE SET state=excluded.state,release=excluded.release,framework_id=excluded.framework_id,source=excluded.source`,
    a.school,
    state,
    release,
    frame.id,
    source,
  );
  return {
    state,
    count: installed,
    release,
    source,
    license: frame.license,
    attribution: frame.attribution,
  };
}
