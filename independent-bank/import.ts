// Offline import from an operator-supplied, independently licensed pack.
// This file is never bundled into the school web service.
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const columns = {
  competency_framework: "release,id,subject,jurisdiction,title",
  competency_definition:
    "release,id,framework_id,code,statement,attribution,license",
  catalog_item:
    "id,family_id,variant_id,variant,state,grade,item_type,stem,config,rubric,presentation,review_status",
  catalog_alignment:
    "catalog_id,release,standard_id,source_label,kind,primary_alignment",
};
type Row = Record<string, any>;
type Pack = Record<keyof typeof columns, Row[]>;
const fail = "Invalid question pack. No changes have been saved.";
function verify(value: unknown): asserts value {
  if (!value) throw new Error(fail);
}
function only(record: Row, names: string) {
  verify(record && typeof record === "object" && !Array.isArray(record));
  const fields = names.split(",");
  verify(Object.keys(record).every((key) => fields.includes(key)));
}
function same(keys: string[], dictionary: Row) {
  verify(
    Array.isArray(keys) &&
      dictionary &&
      keys.length > 0 &&
      Object.keys(dictionary).length === keys.length,
  );
  verify(
    new Set(keys).size === keys.length &&
      keys.every((k) => typeof k === "string" && Object.hasOwn(dictionary, k)),
  );
}
const tags = new Set(
  "p ul li div span strong br table caption tbody thead tr td th math mi mrow mtext mspace mn mo mfrac msqrt mroot msup msub msubsup mover mstyle mpadded img".split(
    " ",
  ),
);
function parts(nodes: any[], depth = 0) {
  verify(Array.isArray(nodes) && depth < 80);
  for (const n of nodes) {
    if (typeof n === "string") continue;
    verify(Array.isArray(n) && tags.has(n[0]));
    const [tag, props, ...kids] = n;
    if (tag === "img") {
      only(props, "alt,width");
      verify(
        kids.length === 1 &&
          typeof kids[0] === "string" &&
          /^<svg\b/i.test(kids[0]),
      );
      verify(
        !/<(?!\/?(?:svg|g|line|polyline|circle|defs|marker|text|polygon|title|path|rect)\b)|\bon\w+\s*=|\bhref\s*=|https?:\/\/(?!www\.w3\.org\/)|url\(\s*[^#]/i.test(
          kids[0],
        ),
      );
    } else {
      only(
        props,
        "width,height,depth,colspan,rowspan,text-align,scroll,accent,rspace,lspace,font-weight,scope,mathvariant,stretchy,linethickness,scriptlevel,display,displaystyle,aria-label,background-color",
      );
      parts(kids, depth + 1);
    }
  }
}

export function validatePack(source: Pack) {
  only(source, Object.keys(columns).join(","));
  for (const [table, fields] of Object.entries(columns)) {
    const entries = source[table as keyof Pack];
    verify(Array.isArray(entries) && entries.length > 0);
    for (const entry of entries) only(entry, fields);
  }
  const ids = new Set(source.catalog_item.map((i) => i.id));
  const primary = new Set();
  verify(ids.size === source.catalog_item.length);
  for (const a of source.catalog_alignment) {
    verify(ids.has(a.catalog_id) && typeof a.primary_alignment === "boolean");
    if (a.primary_alignment) {
      verify(!primary.has(a.catalog_id));
      primary.add(a.catalog_id);
    }
  }
  verify(primary.size === ids.size);
  for (const i of source.catalog_item) {
    const { config: c, rubric: key } = i;
    verify(
      [
        "approved",
        "human_review_pending",
        "pilot_evals_passed_pending_human_review",
      ].includes(i.review_status),
    );
    const layout = JSON.parse(
      gunzipSync(Buffer.from(i.presentation, "base64"), {
        maxOutputLength: 2_000_000,
      }).toString("utf8"),
    );
    only(layout, "body,options,targets");
    verify(layout.body?.length > 0);
    parts(layout.body);
    for (const [name, order] of [
      ["options", "order"],
      ["targets", "targetOrder"],
    ]) {
      if (c[name]) {
        same(c[order], c[name]);
        verify(Object.values(c[name]).every((v) => typeof v === "string"));
      }
      if (layout[name]) {
        same(c[order], layout[name]);
        for (const p of Object.values(layout[name])) parts(p as any[]);
      }
    }
    if (i.item_type === "ShortAnswer" && c.input === "algebra") {
      // Current external packs use linear expression keys only. Do not
      // silently accept equations, inequalities or exact-form constraints.
      only(c, "input,mode,variables");
      verify(
        c.mode === "expression" &&
          Array.isArray(c.variables) &&
          c.variables.length === 1 &&
          /^[a-z]$/.test(c.variables[0]),
      );
      verify(typeof key === "string" && key.length <= 180);
      const polynomial = key
        .replaceAll("−", "-")
        .trim()
        .replace(/\s*([+-])\s*/g, "$1");
      verify(
        /^[+-]?(?:\d*[a-z]|\d+)(?:[+-](?:\d*[a-z]|\d+))*$/.test(polynomial),
      );
      verify(
        polynomial.includes(c.variables[0]) &&
          !/[a-z]/.test(polynomial.replaceAll(c.variables[0], "")),
      );
    } else if (i.item_type === "ShortAnswer") {
      only(c, "forms,unit,input");
      verify(
        typeof key === "string" &&
          key.length <= 64 &&
          Array.isArray(c.forms) &&
          c.forms.length &&
          typeof c.unit === "string",
      );
      verify(
        (c.input === undefined || c.input === "number") &&
          c.forms.every((f: any) =>
            ["integer", "decimal", "fraction", "mixed"].includes(f),
          ),
      );
      const mixed = key.match(/^-?\d+ (\d+)\/(\d+)$/);
      const fraction = key.match(/^-?\d+\/(\d+)$/);
      verify(
        (c.forms.includes("integer") && /^-?\d+$/.test(key)) ||
          (c.forms.includes("decimal") && /^-?\d*\.\d+$/.test(key)) ||
          (c.forms.includes("fraction") &&
            fraction &&
            BigInt(fraction[1]) > 0n) ||
          (c.forms.includes("mixed") &&
            mixed &&
            BigInt(mixed[1]) < BigInt(mixed[2])),
      );
    } else if (i.item_type === "Matching") {
      only(
        c,
        "options,order,targets,targetOrder,reuse,capacityPerTarget,rowHeading",
      );
      same(c.targetOrder, key);
      verify(
        c.capacityPerTarget === 1 &&
          typeof c.reuse === "boolean" &&
          c.order &&
          c.targets,
      );
      verify(Object.values(key).every((x) => c.order.includes(x)));
      if (!c.reuse)
        verify(new Set(Object.values(key)).size === c.targetOrder.length);
    } else {
      only(c, "options,order,min,max");
      verify(["MultipleChoice", "MultipleResponse"].includes(i.item_type));
      verify(
        Array.isArray(key) &&
          new Set(key).size === key.length &&
          key.every((k) => c.order.includes(k)),
      );
      verify(
        c.options &&
          c.min >= 1 &&
          key.length >= c.min &&
          key.length <= c.max &&
          c.max <= c.order.length,
      );
      if (i.item_type === "MultipleChoice") verify(c.max === 1);
    }
  }
}

export async function importPack(db: Client, source: Pack) {
  validatePack(source);
  await db.query("BEGIN");
  try {
    // Refuse to add the catalog to a school's own database.
    const {
      rows: [r],
    } =
      await db.query(`SELECT to_regclass('public.assessment_item') IS NOT NULL OR
      to_regclass('public.organization') IS NOT NULL AS school`);
    verify(!r.school);
    await db.query("SELECT pg_advisory_xact_lock(1254683502)");
    for (const [name, fields] of Object.entries(columns)) {
      const rows = source[name as keyof Pack],
        target = "public.oq_bank_" + name;
      for (let i = 0; i < rows.length; i += 250) {
        const args = [JSON.stringify(rows.slice(i, i + 250))];
        const src =
          "SELECT " +
          fields +
          " FROM jsonb_populate_recordset(NULL::" +
          target +
          ",$1::jsonb)";
        await db.query(
          `INSERT INTO ${target} (${fields}) ${src} ON CONFLICT DO NOTHING`,
          args,
        );
        const mismatch = await db.query(
          `SELECT EXISTS(${src} EXCEPT SELECT ${fields} FROM ${target}) AS conflict`,
          args,
        );
        if (mismatch.rows[0].conflict)
          throw new Error("Revision conflict. Use fresh immutable IDs.");
      }
    }
    const ids = source.catalog_item.map((i) => i.id);
    const {
      rows: [check],
    } = await db.query(
      `SELECT count(*)::int AS total
      FROM public.oq_bank_catalog_alignment WHERE catalog_id=ANY($1::uuid[])`,
      [ids],
    );
    verify(check.total === source.catalog_alignment.length);
    await db.query("COMMIT");
    return { items: ids.length, alignments: check.total };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function readPack(path: string): Promise<Pack> {
  return JSON.parse(
    gunzipSync(await readFile(path), { maxOutputLength: 256_000_000 }).toString(
      "utf8",
    ),
  );
}
export async function connectFile(path: string) {
  const connectionString = (await readFile(path, "utf8")).trim();
  const db = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
  await db.connect();
  return db;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  async function run() {
    if (process.argv.length !== 4)
      throw new Error("Expected a database URL file and an item pack path.");
    const db = await connectFile(process.argv[2]);
    try {
      console.log(await importPack(db, await readPack(process.argv[3])));
    } finally {
      await db.end();
    }
  }
  run().catch((e) => {
    // Never log database URLs, scoring data, SQL details or private question text.
    console.error(
      "Import failed.",
      e.message === fail || e.message.startsWith("Revision conflict")
        ? e.message
        : e.code || e.name,
    );
    process.exitCode = 1;
  });
}
