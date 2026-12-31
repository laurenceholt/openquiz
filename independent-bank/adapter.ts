// Server-only adapter. The caller supplies an authenticated teacher/agent and
// an installation-specific bank connection. Student endpoints never call this.
import { gunzipSync } from "node:zlib";
import type { Pool, PoolClient, Client } from "pg";

type Connection = Pick<Pool | PoolClient | Client, "query">;
type SqlClient = Pick<PoolClient, "query">;
type Filter = {
  state?: string | null;
  grade?: string | number | null;
  type?: string | null;
  standard?: string | null;
  limit?: number | string | null;
  cursor?: string | null;
};
export class BankError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "BankError";
    this.status = status;
  }
}
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
function validatedId(id: string) {
  if (typeof id !== "string" || !uuid.test(id))
    throw new BankError(422, "Invalid item identifier.");
  return id.toLowerCase();
}
function text(value?: string | null) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > 150)
    throw new BankError(422, "Invalid item filter.");
  return value.trim() || null;
}
/** Cursor pages are ordered by immutable UUID. No diagrams or keys in discovery. */
export async function searchBank(
  bank: Connection,
  q: Filter = {},
  picker = false,
) {
  const limit = Number(q.limit ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new BankError(422, "Use a limit from 1 to 100.");
  const grade = typeof q.grade === "number" ? String(q.grade) : q.grade;
  const { rows } = await bank.query(
    `WITH found AS (
      SELECT c.id, c.family_id, c.state, c.grade, c.variant, c.stem, c.item_type, c.review_status
      FROM public.oq_bank_catalog_item c WHERE c.published
      AND ($1::text IS NULL OR c.state=upper($1))
      AND ($2::text IS NULL OR c.grade=$2)
      AND ($3::text IS NULL OR c.item_type=$3)
      AND ($4::text IS NULL OR EXISTS (
        SELECT 1 FROM public.oq_bank_catalog_alignment k
        JOIN public.oq_bank_competency_definition d ON d.release=k.release AND d.id=k.standard_id
        WHERE k.catalog_id=c.id AND (lower(k.source_label)=lower($4) OR lower(d.code)=lower($4)
          OR d.id::text=lower($4))))
      AND ($5::uuid IS NULL OR c.id>$5)
      ORDER BY c.id LIMIT $6
    )
    SELECT c.id,c.family_id AS "familyId",c.state,c.grade,c.variant,c.stem,
      c.item_type AS "itemType", c.review_status AS "reviewStatus",
      array_agg(x.standard_id ORDER BY x.primary_alignment DESC,x.standard_id) AS "standardIds",
      array_agg(x.source_label ORDER BY x.primary_alignment DESC,x.standard_id) AS labels,
      json_agg(json_build_object('id',d.id,'release',d.release,'code',d.code,'statement',d.statement,
        'kind',x.kind,'attribution',d.attribution,'license',d.license)
        ORDER BY x.primary_alignment DESC,x.standard_id) AS standards
    FROM found c JOIN public.oq_bank_catalog_alignment x ON x.catalog_id=c.id
      JOIN public.oq_bank_competency_definition d ON (d.id,d.release)=(x.standard_id,x.release)
    GROUP BY c.id,c.family_id,c.state,c.grade,c.variant,c.stem,c.item_type,c.review_status ORDER BY c.id`,
    [
      text(q.state),
      text(grade),
      text(q.type),
      text(q.standard),
      q.cursor ? validatedId(q.cursor) : null,
      picker ? null : limit + 1,
    ],
  );
  const page = picker ? rows : rows.slice(0, limit);
  const standards = new Map();
  const data = page.map(({ standards: links, ...row }) => {
    for (const d of links) standards.set(d.release + "/" + d.id, d);
    return row;
  });
  return {
    data,
    ...(!data.length && {
      message: q.cursor
        ? "No more questions match these filters."
        : grade && !q.state && !q.standard && !q.type
          ? "The question bank has nothing for grade " + grade + " yet."
          : grade || q.state || q.standard || q.type
            ? "No published questions match these filters. Try a different grade, state, type or standard."
            : "The question bank has no published questions yet.",
    }),
    standards: Array.from(standards.values()),
    nextCursor: !picker && rows.length > limit ? page[limit - 1].id : null,
  };
}

/** Explicit projection. No scoring key, source item or private production metadata. */
export async function previewBank(bank: Connection, id: string) {
  const { rows } = await bank.query(
    `SELECT c.id,c.family_id AS "familyId",c.state,c.grade,c.variant,c.item_type AS "itemType",
       c.stem,c.config,c.presentation,c.review_status AS "reviewStatus"
     FROM public.oq_bank_catalog_item c WHERE c.published AND c.id=$1`,
    [validatedId(id)],
  );
  if (!rows.length) return null;
  const { presentation, ...item } = rows[0];
  const layout = JSON.parse(
    gunzipSync(Buffer.from(presentation, "base64"), {
      maxOutputLength: 2_000_000,
    }).toString("utf8"),
  );
  return { ...item, layout };
}

/**
 * Call only after checking the teacher/agent's active school and authorization.
 * school must be a checked-out client INSIDE the caller's quiz transaction.
 * The external database receives only external UUIDs.
 * One read supplies the exact revisions. After commit scoring, viewing and
 * reporting stay available even if that database goes offline.
 */
export async function pinBank(
  bank: Connection,
  school: SqlClient,
  schoolId: string,
  itemIds: string[],
) {
  const ids = itemIds.map(validatedId);
  if (ids.length < 1 || ids.length > 100 || new Set(ids).size !== ids.length)
    throw new BankError(422, "Select 1–100 distinct questions.");
  const { rows: owned } = await school.query(
    `SELECT id FROM assessment_item WHERE school_id=$1 AND id=ANY($2::uuid[]) AND published`,
    [schoolId, ids],
  );
  const localIds = new Set(owned.map((item) => item.id));
  const external = ids.filter((id) => !localIds.has(id));
  if (!external.length) return ids;

  const { rows: snapshots } = await bank.query(
    `SELECT c.id,c.family_id,c.variant_id,c.variant,c.state,c.grade,c.item_type,c.stem,c.config,
      c.rubric,c.presentation,c.review_status,
      jsonb_agg(to_jsonb(k) ORDER BY k.standard_id) AS links,
      jsonb_agg(to_jsonb(d) ORDER BY d.id) AS definitions,
      jsonb_agg(to_jsonb(f) ORDER BY f.id) AS frameworks
    FROM public.oq_bank_catalog_item c
    JOIN public.oq_bank_catalog_alignment k ON k.catalog_id=c.id
    JOIN public.oq_bank_competency_definition d ON (d.release,d.id)=(k.release,k.standard_id)
    JOIN public.oq_bank_competency_framework f ON (f.release,f.id)=(d.release,d.framework_id)
    WHERE c.published AND c.id=ANY($1::uuid[]) GROUP BY c.id ORDER BY c.id`,
    [external],
  );
  if (snapshots.length !== external.length)
    throw new BankError(404, "Question unavailable.");
  // Table and column names are fixed in source. All values are bound, including
  // large presentation trees, rather than interpolated into a SQL statement.
  const insert = async (table: string, fields: string, values: unknown[]) => {
    await school.query(
      `INSERT INTO ${table} (${fields}) SELECT DISTINCT ${fields}
       FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)
       ORDER BY 1,2 ON CONFLICT DO NOTHING`,
      [JSON.stringify(values)],
    );
  };
  await insert(
    "competency_framework",
    "release,id,subject,jurisdiction,title",
    snapshots.flatMap((s) => s.frameworks),
  );
  const defs = snapshots.flatMap((s) => s.definitions);
  await insert(
    "competency_definition",
    "release,id,framework_id,code,statement,attribution,license",
    defs,
  );
  const mismatch = await school.query(
    `SELECT 1 FROM jsonb_populate_recordset(NULL::competency_definition,$1::jsonb) v
     JOIN competency_definition d USING(release,id)
     WHERE (v.code,v.framework_id) IS DISTINCT FROM (d.code,d.framework_id) LIMIT 1`,
    [JSON.stringify(defs)],
  );
  if (mismatch.rows.length)
    throw new BankError(409, "Incompatible standards release.");
  const questions = snapshots.map(
    ({ links, definitions, frameworks, ...item }) => item,
  );
  const fields =
    "id,family_id,variant_id,variant,state,grade,item_type,stem,config,rubric,presentation,review_status";
  await insert("catalog_item", fields, questions);
  const changed = await school.query(
    `SELECT ${fields} FROM jsonb_populate_recordset(NULL::catalog_item,$1::jsonb)
     EXCEPT SELECT ${fields} FROM catalog_item WHERE id=ANY($2::uuid[]) AND published`,
    [JSON.stringify(questions), external],
  );
  if (changed.rows.length)
    throw new BankError(409, "Incompatible or retired question revision.");
  const links = snapshots.flatMap((s) => s.links);
  await insert(
    "catalog_alignment",
    "catalog_id,release,standard_id,source_label,kind,primary_alignment",
    links,
  );
  const inconsistentLinks = await school.query(
    `WITH required AS (SELECT * FROM jsonb_populate_recordset(NULL::catalog_alignment,$1::jsonb)),
       saved AS (SELECT * FROM catalog_alignment WHERE catalog_id=ANY($2::uuid[]))
      (SELECT * FROM required EXCEPT SELECT * FROM saved)
      UNION ALL (SELECT * FROM saved EXCEPT SELECT * FROM required) LIMIT 1`,
    [JSON.stringify(links), external],
  );
  if (inconsistentLinks.rows.length)
    throw new BankError(409, "Incompatible question alignments.");
  await school.query(
    `INSERT INTO assessment_item(school_id,catalog_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published)
     SELECT $1,c.id,c.family_id,'Mathematics',c.grade,c.item_type,c.stem,c.config,c.rubric,
          'Practice variant · separate content rights',true
     FROM catalog_item c WHERE c.id=ANY($2::uuid[]) AND c.published ORDER BY c.id
     ON CONFLICT (school_id,catalog_id) DO NOTHING`,
    [schoolId, external],
  );
  await school.query(
    `INSERT INTO competency_def_association(school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
     SELECT i.school_id,i.id,k.release,k.standard_id,k.primary_alignment,k.source_label,
       CASE WHEN c.review_status='approved' THEN 'approved' ELSE 'demo' END
     FROM assessment_item i JOIN catalog_item c ON c.id=i.catalog_id
       JOIN catalog_alignment k ON k.catalog_id=c.id
     WHERE i.school_id=$1 AND i.catalog_id=ANY($2::uuid[]) AND i.published
     ORDER BY i.id,k.standard_id ON CONFLICT DO NOTHING`,
    [schoolId, external],
  );
  const pinned = await school.query(
    "SELECT id,catalog_id FROM assessment_item WHERE school_id=$1 AND catalog_id=ANY($2::uuid[]) AND published",
    [schoolId, external],
  );
  if (pinned.rows.length !== external.length)
    throw new BankError(404, "Question unavailable.");
  const map = new Map<string, string>(
    pinned.rows.map((v) => [v.catalog_id, v.id]),
  );
  const result = ids.map((id) => map.get(id) ?? id);
  if (new Set(result).size !== result.length)
    throw new BankError(422, "Duplicate question revision.");
  return result;
}
