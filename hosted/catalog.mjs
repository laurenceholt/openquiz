import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { check, one, rows, valid, uuid, page } from "./db.mjs";
import { score } from "../demo/room.mjs";

// An optional, operator-supplied data pack. No HTTP upload, keys, source
// snapshots or content repository access. Seed once, under the request's
// transaction, even when two teachers open the first assignment together.
const pack = "private-bank/variants.json.gz";
export async function seedCatalog(db) {
  if (await one(db, "SELECT 1 FROM catalog_item LIMIT 1")) return;
  let data;
  try {
    data = await readFile(pack);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  await db.query("LOCK TABLE catalog_item IN SHARE ROW EXCLUSIVE MODE");
  if (await one(db, "SELECT 1 FROM catalog_item LIMIT 1")) return;
  await loadPack(db, JSON.parse(gunzipSync(data)));
}

export async function loadPack(db, source) {
  for (const item of source.catalog_item) {
    if (!score({ ...item, itemType: item.item_type }, item.rubric) || !unpack(item).layout.body?.length)
      throw Error("Invalid question pack");
  }
  const columns = {
    competency_framework: "release,id,subject,jurisdiction,title",
    competency_definition: "release,id,framework_id,code,statement,license,attribution",
    catalog_item:
      "id,family_id,variant_id,variant,state,grade,item_type,stem,config,rubric,presentation,review_status",
    catalog_alignment: "catalog_id,release,standard_id,source_label,kind,primary_alignment",
  };
  for (const [table, fields] of Object.entries(columns)) {
    const records = source[table];
    for (let i = 0; i < records.length; i += 750) {
      await db.query(
        "INSERT INTO " +
          table +
          " (" +
          fields +
          ") SELECT " +
          fields +
          " FROM jsonb_populate_recordset(NULL::" +
          table +
          ",$1::jsonb)" +
          (table.startsWith("competency_") ? " ON CONFLICT DO NOTHING" : ""),
        [JSON.stringify(records.slice(i, i + 750))],
      );
    }
  }
  if (
    await one(
      db,
      "SELECT 1 FROM catalog_item c WHERE NOT EXISTS (SELECT FROM catalog_alignment a WHERE a.catalog_id=c.id AND a.primary_alignment) LIMIT 1",
    )
  )
    throw Error("Missing catalog alignment");
}

// Presentation consists only of data for the math renderer. Never project
// the private scoring field onto either the preview or the student response.
export function unpack({ presentation, ...question }) {
  if (presentation) question.layout = JSON.parse(gunzipSync(Buffer.from(presentation, "base64")));
  return question;
}
export async function catalog(db, id, q) {
  if (id) {
    valid(uuid(id));
    const row = await one(
      db,
      `SELECT id, family_id AS "familyId", state,grade,variant,
      stem,item_type AS "itemType",config,presentation,review_status AS "reviewStatus"
      FROM catalog_item WHERE id=$1 AND published`,
      [id],
    );
    check(row);
    return unpack(row);
  }
  await seedCatalog(db);
  // A compact index for instant filtering. The browser fetches diagrams
  // and response controls only on preview. API callers may filter here too.
  const selected = await rows(
    db,
    `SELECT c.id,c.family_id AS "familyId",c.state,c.grade,c.variant,c.stem,
      c.item_type AS "itemType",c.review_status AS "reviewStatus",
      array_agg(a.standard_id ORDER BY a.primary_alignment DESC,a.standard_id) AS "standardIds",
      array_agg(a.source_label ORDER BY a.primary_alignment DESC,a.standard_id) AS labels
    FROM catalog_item c JOIN catalog_alignment a ON a.catalog_id=c.id
    WHERE c.published AND ($1::text IS NULL OR c.state=$1) AND ($2::text IS NULL OR c.grade=$2)
    AND ($3::text IS NULL OR c.item_type=$3)
    AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM catalog_alignment k
      JOIN competency_definition d ON d.id=k.standard_id AND d.release=k.release
      WHERE k.catalog_id=c.id AND (lower(k.source_label)=lower($4) OR lower(d.code)=lower($4) OR d.id::text=$4)))
    GROUP BY c.id ORDER BY c.state DESC,length(c.grade),c.grade,c.family_id,c.variant`,
    [q("state")?.toUpperCase() || null, q("grade"), q("type"), q("standard")],
  );
  const standards = await rows(
    db,
    `SELECT DISTINCT d.id,d.code,d.release,d.statement,k.kind
    FROM competency_definition d JOIN catalog_alignment k ON k.release=d.release AND k.standard_id=d.id
    WHERE k.catalog_id=ANY($1::uuid[])`,
    [selected.map((r) => r.id)],
  );
  return { ...page(selected), standards };
}

// Keep school-owned IDs for all existing assignment and response FKs.
// Handling the catalog IDs in one transaction also preserves retry semantics.
export async function pin(db, school, ids) {
  const args = [school, ids];
  await db.query(
    `INSERT INTO assessment_item(school_id,catalog_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published)
    SELECT $1,c.id,c.family_id,'Mathematics',c.grade,c.item_type,c.stem,c.config,c.rubric,
      'Practice variant · separate content rights · pending review',true
    FROM catalog_item c WHERE c.id=ANY($2::uuid[]) AND c.published ORDER BY c.id
    ON CONFLICT (school_id,catalog_id) DO NOTHING`,
    args,
  );
  const local = await rows(
    db,
    `SELECT id,catalog_id FROM assessment_item
    WHERE school_id=$1 AND catalog_id=ANY($2::uuid[])`,
    args,
  );
  if (!local.length) return ids;
  await db.query(
    `INSERT INTO competency_def_association(school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
    SELECT i.school_id,i.id,a.release,a.standard_id,a.primary_alignment,a.source_label,'demo'
    FROM assessment_item i JOIN catalog_alignment a ON i.catalog_id=a.catalog_id
    WHERE i.school_id=$1 AND i.catalog_id=ANY($2::uuid[]) ORDER BY i.id,a.standard_id
    ON CONFLICT DO NOTHING`,
    args,
  );
  const mapped = new Map(local.map((x) => [x.catalog_id, x.id]));
  const result = ids.map((id) => mapped.get(id) || id);
  valid(new Set(result).size === ids.length);
  return result;
}
