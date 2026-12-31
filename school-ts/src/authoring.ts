import { pin } from "./external.ts";
import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  same,
  page,
  enumerate,
  some,
  unique,
  contains,
  project,
  toList,
  lengthOf,
  digest as contentHash,
} from "./core.ts";
import { gzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { VISIBLE } from "./bank.ts";
import { prepare } from "./math/index.ts";
import { readQti, writeQti } from "./qti.ts";
import { validateQuestion } from "./validate.ts";
const qtiFields = [
  "subject",
  "grade",
  "rights",
  "release",
  "standardIds",
  "componentIds",
  "sourceLabels",
  "sourceReference",
];
const UNALIGNED = "00000000-0000-0000-0000-000000000001";
const LABELS = "variant-labels-v1";
export async function write(
  a: Actor,
  key: string,
  action: any,
  payload: any,
  work: any,
): Promise<any> {
  let digest: any, encoded: any, prior: any, result: any;
  encoded = Buffer.from(JSON.stringify([action, payload]));
  digest = contentHash(encoded);
  await a.db.execute(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text,872399))",
    `${a.credential}/${key}`,
  );
  prior = await a.db.fetchrow(
    `SELECT request_hash,result FROM content_write
                  WHERE credential_id=$1 AND request_key=$2`,
    a.credential,
    key,
  );
  if (present(prior)) {
    if (present(!same(prior.request_hash, digest))) {
      fail(409, "Key already used for a different content operation.");
    }
    return prior.result;
  }
  result = await work();
  await a.db.execute(
    "INSERT INTO content_write VALUES($1,$2,$3,$4)",
    a.credential,
    key,
    digest,
    result,
  );
  return result;
}
export async function learning_components(
  a: Actor,
  release: any,
  standardId: any,
  q: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    `SELECT c.id,c.release,c.description,c.attribution,c.license,
          array_agg(t.standard_id ORDER BY d.code,d.id) AS "standardIds",
          array_agg(d.code ORDER BY d.code,d.id) AS "standardCodes"
        FROM learning_component c JOIN component_support t ON (c.release,c.id)=(t.release,t.component_id)
        JOIN competency_definition d ON (d.release,d.id)=(t.release,t.standard_id)
        WHERE ($1::text IS NULL OR c.release=$1)
          AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM component_support s WHERE
              (s.release,s.component_id,s.standard_id)=(c.release,c.id,$2)))
          AND ($3::text IS NULL OR strpos(lower(c.description),lower($3))>0 OR c.id::text=$3)
          AND ($4::text IS NULL OR c.release||'/'||c.id::text>$4)
        GROUP BY c.release,c.id ORDER BY c.release||'/'||c.id::text LIMIT $5`,
    release,
    standardId,
    q,
    cursor,
    limit + 1,
  );
  return {
    data: rows.slice(0, limit),
    nextCursor: present(lengthOf(rows) > limit)
      ? `${rows[limit - 1]["release"]}/${rows[limit - 1]["id"]}`
      : null,
  };
}
export async function create_passage(
  a: Actor,
  cmd: { title: string; text: string },
  key: string,
) {
  return write(a, key, "passage", cmd, async () => ({
    id: await a.db.fetchval(
      "INSERT INTO reading_passage(school_id,author_id,title,body) VALUES($1,$2,$3,$4) RETURNING id",
      a.school,
      a.person,
      cmd.title,
      cmd.text,
    ),
  }));
}
export async function get_passage(a: Actor, passageId: string) {
  const row = await a.db.fetchrow(
    "SELECT id,title,body AS text FROM reading_passage WHERE school_id=$1 AND id=$2",
    a.school,
    passageId,
  );
  if (!row) missing();
  return row;
}
async function align(a: Actor, cmd: any): Promise<any> {
  if (cmd.passageId) await get_passage(a, cmd.passageId);
  let hits: any, rows: any;
  if (!present(cmd.release)) {
    return [];
  }
  rows = await a.db.fetch(
    `SELECT d.id,d.code,s.component_id
        FROM competency_definition d
        JOIN competency_framework f ON (f.release,f.id)=(d.release,d.framework_id)
        LEFT JOIN component_support s ON (s.release,s.standard_id)=(d.release,d.id)
             AND s.component_id=ANY($3::uuid[])
        WHERE d.release=$1 AND (d.id=ANY($2::uuid[]) OR s.component_id IS NOT NULL)
            AND lower(f.subject)=lower($4)
        ORDER BY array_position($2,d.id) NULLS LAST, f.jurisdiction='Multi-State' DESC,d.code,d.id`,
    cmd.release,
    cmd.standardIds,
    cmd.componentIds,
    cmd.subject,
  );
  hits = unique(
    rows
      .filter((r: any) => present(r.component_id))
      .map((r: any) => r.component_id),
  );
  if (
    present(
      !same(unique(cmd.componentIds).sort(), hits.sort()) ||
        cmd.standardIds.some(
          (id: string) => !rows.some((r: any) => r.id === id),
        ),
    )
  ) {
    fail(422, "Unknown alignment for this subject and release.");
  }
  if (
    present(
      hits.length &&
        cmd.standardIds.length &&
        !present(
          some(
            rows.map(
              (r: any) => same(r.id, cmd.standardIds[0]) && r.component_id,
            ),
          ),
        ),
    )
  ) {
    fail(
      422,
      "The primary standard must be supported by a selected component.",
    );
  }
  return toList(
    Object.entries(Object.fromEntries(rows.map((r: any) => [r.id, r.code]))),
  );
}
function scoringWarnings(config: any): string[] {
  return config.input === "algebra" && config.mode === "equation"
    ? [
        "Equation scoring accepts any equation with the same solutions. Copying the original equation can earn full credit. For a solve question, ask for the value of the unknown and use a number answer.",
      ]
    : [];
}
export async function preview_question(a: Actor, cmd: any): Promise<any> {
  await align(a, cmd);
  return {
    ...(cmd.passageId && { passageId: cmd.passageId }),
    itemType: cmd.itemType,
    stem: cmd.stem,
    config: cmd.config,
    layout: prepare(cmd),
    warnings: scoringWarnings(cmd.config),
  };
}
async function fetch_source(a: Actor, item_id: any): Promise<any> {
  let row: any;
  row = await a.db.fetchrow(
    `SELECT i.*,
         coalesce(i.presentation,c.presentation) AS display
         FROM assessment_item i LEFT JOIN catalog_item c ON c.id=i.catalog_id
         WHERE i.school_id=$1 AND i.id=$2 AND i.published AND coalesce(c.published,true)
         AND EXISTS(SELECT 1 FROM competency_def_association k WHERE k.item_id=i.id
          AND k.primary_alignment AND k.review_status IN ('approved','demo'))`,
    a.school,
    item_id,
  );
  if (!present(row)) {
    missing();
  }
  return row;
}
async function receipt(a: Actor, item_id: any): Promise<any> {
  let row: any;
  row = await a.db.fetchrow(
    `SELECT i.config,i.id AS "itemId",i.question_id AS "questionId",
          i.family_id AS "familyId",i.question_version AS version,
          ARRAY(SELECT t.standard_id FROM competency_def_association t WHERE t.item_id=i.id
           AND t.release<>$3 ORDER BY t.primary_alignment DESC,t.standard_id) AS "standardIds",
          ARRAY(SELECT c.component_id FROM item_learning_component c WHERE c.item_id=i.id
           ORDER BY c.component_id) AS "componentIds"
         FROM assessment_item i WHERE i.school_id=$1 AND i.id=$2`,
    a.school,
    item_id,
    LABELS,
  );
  const { config, ...result } = row;
  return { ...result, warnings: scoringWarnings(config) };
}
export async function question_revision(
  a: Actor,
  itemId: string,
): Promise<any> {
  let row: any;
  a.resource = itemId;
  row = await fetch_source(a, itemId);
  if (!present(row.question_id)) {
    missing();
  }
  return {
    ...(await receipt(a, itemId)),
    definition: row.authoring,
    copiedFrom: row.copied_from,
  };
}
async function publish(a: Actor, cmd: any, prior: any = null): Promise<any> {
  let display: any,
    family_id: any,
    item_id: any,
    layout: any,
    pairs: any,
    question_id: any,
    version: any;
  pairs = await align(a, cmd);
  layout = prepare(cmd);
  display = gzipSync(Buffer.from(JSON.stringify(layout))).toString("base64");
  if (present(prior)) {
    if (present(!same(prior.author_id, a.person))) {
      fail(403, "Only the question author may revise it. Make a copy instead.");
    }
    family_id = prior.family_id;
    question_id = prior.question_id;
    version = prior.question_version + 1;
  } else {
    [family_id, question_id, version] = [randomUUID(), randomUUID(), 1];
  }
  item_id = await a.db.fetchval(
    `INSERT INTO assessment_item
       (school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published,
        presentation,question_id,question_version,author_id,authoring,passage_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (school_id,question_id,question_version) DO NOTHING RETURNING id`,
    a.school,
    family_id,
    cmd.subject,
    cmd.grade,
    cmd.itemType,
    cmd.stem,
    cmd.config,
    JSON.stringify(cmd.rubric),
    cmd.rights,
    display,
    question_id,
    version,
    a.person,
    cmd,
    cmd.passageId,
  );
  if (!present(item_id)) {
    fail(409, "A newer question revision already exists.");
  }
  await a.db.executemany(
    `INSERT INTO competency_def_association
       (school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
       VALUES($1,$2,$3,$4,$5,$6,'approved')`,
    enumerate(pairs.length ? pairs : [[UNALIGNED, "Unaligned"]]).map(
      ([n, [sid, code]]: any) => [
        a.school,
        item_id,
        cmd.release || LABELS,
        sid,
        same(n, 0),
        code,
      ],
    ),
  );
  await a.db.executemany(
    `INSERT INTO item_learning_component
       (school_id,item_id,release,component_id) VALUES($1,$2,$3,$4)`,
    cmd.componentIds.map((cid: any) => [a.school, item_id, cmd.release, cid]),
  );
  a.resource = item_id;
  return await receipt(a, item_id);
}
export async function create_question(
  a: Actor,
  cmd: any,
  key: string,
): Promise<any> {
  return await write(a, key, "create", cmd, () => publish(a, cmd));
}
export async function revise_question(
  a: Actor,
  itemId: string,
  cmd: any,
  key: string,
): Promise<any> {
  async function work(): Promise<any> {
    return await publish(a, cmd, await fetch_source(a, itemId));
  }
  return await write(a, key, "revise/" + String(itemId), cmd, work);
}
export async function duplicate_question(
  a: Actor,
  itemId: string,
  key: string,
): Promise<any> {
  let item_id: any, row: any;
  async function work(): Promise<any> {
    let item_id: any, row: any;
    row = await fetch_source(a, itemId);
    item_id = await a.db.fetchval(
      `INSERT INTO assessment_item
             (school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published,
              presentation,question_id,question_version,author_id,authoring,copied_from,passage_id)
             SELECT school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,true,
              $3,gen_random_uuid(),1,$4,coalesce(authoring,'null'::jsonb),id,passage_id
             FROM assessment_item WHERE school_id=$1 AND id=$2 RETURNING id`,
      a.school,
      itemId,
      row.display,
      a.person,
    );
    await a.db.execute(
      `INSERT INTO competency_def_association
             (school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
             SELECT school_id,$2,release,standard_id,primary_alignment,source_label,review_status
             FROM competency_def_association WHERE item_id=$1`,
      itemId,
      item_id,
    );
    await a.db.execute(
      `INSERT INTO item_learning_component
             SELECT school_id,$2,release,component_id FROM item_learning_component WHERE item_id=$1`,
      itemId,
      item_id,
    );
    a.resource = item_id;
    return await receipt(a, item_id);
  }
  return await write(a, key, "duplicate", itemId, work);
}
async function check_items(a: Actor, items: any): Promise<any> {
  if (
    present(
      items &&
        !same(
          lengthOf(
            await a.db.fetch(
              "SELECT i.id" +
                VISIBLE +
                " AND i.id=ANY($2::uuid[]) FOR SHARE OF i,k",
              a.school,
              items,
            ),
          ),
          lengthOf(items),
        ),
    )
  ) {
    missing();
  }
}
const COLLECTION = `SELECT f.id,f.title,f.version,f.author_id AS "authorId",
    ARRAY(SELECT t.item_id FROM collection_item t
       WHERE t.collection_id=f.id ORDER BY t.item_id) AS "itemIds"
    FROM question_collection f WHERE f.school_id=$1`;
export async function collections(
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    COLLECTION +
      ` AND ($2::uuid IS NULL OR f.id>$2)
      ORDER BY f.id LIMIT $3`,
    a.school,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
export async function get_collection(
  a: Actor,
  collectionId: string,
): Promise<any> {
  let row: any;
  a.resource = collectionId;
  row = await a.db.fetchrow(
    COLLECTION + " AND f.id=$2",
    a.school,
    collectionId,
  );
  if (!present(row)) {
    missing();
  }
  return row;
}
async function save_collection(
  a: Actor,
  cmd: any,
  collection_id: any = null,
): Promise<any> {
  let changed: any, old: any;
  await check_items(a, cmd.itemIds);
  if (present(collection_id)) {
    old = await get_collection(a, collection_id);
    if (present(!same(old.authorId, a.person))) {
      fail(403, "Only the collection author can edit it.");
    }
    changed = await a.db.fetchval(
      `UPDATE question_collection SET title=$4,version=version+1
             WHERE school_id=$1 AND id=$2 AND version=$3 RETURNING id`,
      a.school,
      collection_id,
      cmd.version,
      cmd.title,
    );
    if (!present(changed)) {
      fail(409, "Refresh this collection before updating.");
    }
    await a.db.execute(
      "DELETE FROM collection_item WHERE collection_id=$1",
      collection_id,
    );
  } else {
    collection_id = await a.db.fetchval(
      `INSERT INTO question_collection(school_id,author_id,title)
            VALUES($1,$2,$3) RETURNING id`,
      a.school,
      a.person,
      cmd.title,
    );
  }
  await a.db.executemany(
    `INSERT INTO collection_item (school_id,collection_id,item_id)
                            VALUES ($1,$2,$3)`,
    cmd.itemIds.map((item: any) => [a.school, collection_id, item]),
  );
  return await get_collection(a, collection_id);
}
export async function create_collection(
  a: Actor,
  cmd: any,
  key: string,
): Promise<any> {
  return await write(a, key, "collection", cmd, () => save_collection(a, cmd));
}
export async function update_collection(
  a: Actor,
  collectionId: string,
  cmd: any,
  key: string,
): Promise<any> {
  return await write(a, key, "collection/" + String(collectionId), cmd, () =>
    save_collection(a, cmd, collectionId),
  );
}
const QUIZ_FIELDS = `id AS "quizRevisionId",quiz_id AS "quizId",title,
       author_id AS "authorId",version,item_ids AS "itemIds" `;
export async function quizzes(
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    "SELECT DISTINCT ON (quiz_id) " +
      QUIZ_FIELDS +
      `FROM quiz_revision WHERE school_id=$1 AND ($2::uuid IS NULL OR quiz_id>$2)
           ORDER BY quiz_id,version DESC LIMIT $3`,
    a.school,
    cursor,
    limit + 1,
  );
  return page(rows, limit, "quizId");
}
export async function get_quiz(
  a: Actor,
  quizId: string,
  version: any,
): Promise<any> {
  let row: any;
  a.resource = quizId;
  row = await a.db.fetchrow(
    "SELECT " +
      QUIZ_FIELDS +
      `FROM quiz_revision
       WHERE school_id=$1 AND quiz_id=$2 AND ($3::int IS NULL OR version=$3)
       ORDER BY version DESC LIMIT 1`,
    a.school,
    quizId,
    version,
  );
  if (!present(row)) {
    missing();
  }
  return row;
}
async function save_quiz(
  a: Actor,
  cmd: any,
  quiz_id: any = null,
): Promise<any> {
  let old: any, row: any, version: any;
  if (present(quiz_id)) {
    old = await get_quiz(a, quiz_id, null);
    if (present(!same(old.authorId, a.person))) {
      fail(403, "Use create_quiz for a separate copy.");
    }
    if (present(!same(old.version, cmd.version))) {
      fail(409, "A newer quiz revision exists.");
    }
    version = old.version + 1;
  } else {
    version = 1;
    quiz_id = randomUUID();
  }
  cmd = { ...cmd, itemIds: await pin(a, cmd.itemIds) };
  await check_items(a, cmd.itemIds);
  row = await a.db.fetchrow(
    `INSERT INTO quiz_revision(school_id,quiz_id,author_id,title,version,item_ids)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (school_id,quiz_id,version) DO NOTHING RETURNING ` +
      QUIZ_FIELDS,
    a.school,
    quiz_id,
    a.person,
    cmd.title,
    version,
    cmd.itemIds,
  );
  if (!present(row)) {
    fail(409, "A newer quiz revision exists.");
  }
  a.resource = row.quizRevisionId;
  return row;
}
export async function create_quiz(
  a: Actor,
  cmd: any,
  key: string,
): Promise<any> {
  return await write(a, key, "quiz", cmd, () => save_quiz(a, cmd));
}
export async function revise_quiz(
  a: Actor,
  quizId: string,
  cmd: any,
  key: string,
): Promise<any> {
  return await write(a, key, "quiz/" + String(quizId), cmd, () =>
    save_quiz(a, cmd, quizId),
  );
}
export async function export_question_qti(
  a: Actor,
  itemId: string,
): Promise<any> {
  let data: any, xml: any;
  a.resource = itemId;
  data = (await fetch_source(a, itemId)).authoring;
  if (!present(data)) {
    fail(422, "This source is available only in the installed bank.");
  }
  try {
    xml = writeQti(itemId, data);
  } catch (exc: any) {
    fail(422, String(exc));
  }
  return {
    xml: xml,
    ...Object.fromEntries(
      qtiFields
        .filter((k: any) => present(contains(data, k)))
        .map((k: any) => [k, data[k]]),
    ),
  };
}
export async function import_question_qti(
  a: Actor,
  cmd: any,
  key: string,
): Promise<any> {
  let fields: any, question: any;
  try {
    fields = readQti(cmd.xml);
  } catch (exc: any) {
    fail(422, String(exc));
  }
  try {
    question = validateQuestion({ ...project(cmd, ["xml"]), ...fields });
  } catch (exc: any) {
    fail(422, "Invalid scoring or content for this QTI interaction.");
  }
  return await write(a, key, "qti", cmd, () => publish(a, question));
}
export async function import_collection(
  a: Actor,
  cmd: any,
  key: string,
): Promise<any> {
  async function work(): Promise<any> {
    const itemIds: string[] = [];
    const warnings: string[] = [];
    for (const q of cmd.questions) {
      const revision = await publish(a, q);
      itemIds.push(revision.itemId);
      for (const warning of revision.warnings)
        warnings.push("Question " + itemIds.length + ". " + warning);
    }
    const collection = await save_collection(a, { title: cmd.title, itemIds });
    return { ...collection, warnings };
  }
  return await write(a, key, "json-import", cmd, work);
}
export async function export_collection(
  a: Actor,
  collectionId: string,
): Promise<any> {
  let folder: any, rows: any;
  folder = await get_collection(a, collectionId);
  rows = await a.db.fetch(
    "SELECT i.authoring" + VISIBLE + " AND i.id=ANY($2::uuid[]) ORDER BY i.id",
    a.school,
    folder.itemIds,
  );
  if (
    present(
      !same(lengthOf(rows), lengthOf(folder.itemIds)) ||
        some(rows.map((r: any) => !present(r.authoring))),
    )
  ) {
    fail(
      422,
      "Only collections consisting entirely of native questions can be exported.",
    );
  }
  return { title: folder.title, questions: rows.map((r: any) => r.authoring) };
}
