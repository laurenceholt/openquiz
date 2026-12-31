import { unpack } from "./presentation.ts";
import {
  type Actor,
  type Context,
  missing,
  present,
  page,
  lengthOf,
} from "./core.ts";

const STANDARD = `SELECT d.id,d.release,d.code,f.jurisdiction,f.subject,d.statement,d.attribution,d.license
FROM competency_definition d JOIN competency_framework f
ON (f.release,f.id)=(d.release,d.framework_id)`;
export async function standards(
  a: Actor,
  subject: any,
  jurisdiction: any,
  code: any,
  release: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    STANDARD +
      `
        WHERE d.id<>'00000000-0000-0000-0000-000000000001'
          AND ($1::text IS NULL OR lower(f.subject)=lower($1))
          AND ($2::text IS NULL OR lower(f.jurisdiction)=lower($2))
          AND ($3::text IS NULL OR lower(d.code)=lower($3)) AND ($4::text IS NULL OR d.release=$4)
          AND ($5::text IS NULL OR d.release||'/'||d.id::text > $5)
        ORDER BY d.release||'/'||d.id::text LIMIT $6`,
    subject,
    jurisdiction,
    code,
    release,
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
export async function standard(
  standardId: any,
  release: any,
  a: Actor,
): Promise<any> {
  let d: any, links: any;
  a.resource = standardId;
  d = await a.db.fetchrow(
    STANDARD +
      " WHERE d.id=$1 AND d.release=$2 AND d.id<>'00000000-0000-0000-0000-000000000001'",
    standardId,
    release,
  );
  if (!present(d)) {
    missing();
  }
  links = await a.db.fetch(
    `SELECT CASE WHEN l.relation='buildsTowards' THEN 'hasPrerequisite'
        ELSE l.relation END AS relation,d.id AS "targetId",d.code,l.similarity
        FROM standard_link l JOIN competency_definition d ON d.release=l.release AND
          ((l.relation='buildsTowards' AND l.origin=d.id AND l.destination=$1)
           OR (l.relation='hasStandardAlignment' AND l.origin=$1 AND l.destination=d.id))
        WHERE l.release=$2 ORDER BY d.code,d.id`,
    standardId,
    release,
  );
  return { ...d, links: links };
}
export const VISIBLE = `
    FROM assessment_item i JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
    JOIN competency_definition d ON (d.id,d.release)=(k.standard_id,k.release)
    LEFT JOIN catalog_item c ON c.id=i.catalog_id
    WHERE i.school_id=$1 AND i.published AND coalesce(c.published,true)
      AND k.review_status IN ('approved','demo')`;
const BANK =
  `SELECT i.id,i.family_id AS "familyId",i.passage_id AS "passageId", i.subject,i.grade,i.item_type AS "itemType",i.stem,
    i.config, i.rights, k.release, k.standard_id AS "primaryStandardId", d.code AS "standardCode",
    coalesce(c.review_status,k.review_status) AS "reviewStatus",c.state,c.variant,
    ARRAY(SELECT b.code FROM competency_def_association t JOIN competency_definition b
      ON (b.id,b.release)=(t.standard_id,t.release) WHERE t.item_id=i.id
      ORDER BY t.primary_alignment DESC,t.standard_id) AS "standardCodes" {extra}` +
  VISIBLE;
const FILTERS = `
    AND ($2::text IS NULL OR c.state=upper($2)) AND ($3::text IS NULL OR i.grade=$3)
    AND ($4::text IS NULL OR i.item_type=$4)
    AND EXISTS (SELECT 1 FROM competency_def_association t JOIN competency_definition b
        ON (b.id,b.release)=(t.standard_id,t.release) WHERE t.item_id=i.id
        AND ($5::text IS NULL OR lower(t.source_label)=lower($5) OR lower(b.code)=lower($5)
            OR b.id::text=$5)
        AND ($6::uuid IS NULL OR t.standard_id=$6) AND ($7::text IS NULL OR t.release=$7)
        AND ($8::text IS NULL OR strpos(lower(i.stem),lower($8))>0
             OR strpos(lower(concat_ws(' ',b.code,t.source_label,b.statement)),lower($8))>0))`;
export async function item_bank(
  a: Actor,
  subject: any,
  state: any,
  grade: any,
  itemType: any,
  standard: any,
  standardId: any,
  release: any,
  familyId: any,
  variant: any,
  source: any,
  q: any,
  componentId: any,
  collectionId: string,
  includePrior: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    BANK.replace("{extra}", "") +
      FILTERS +
      `
        AND ($9::text IS NULL OR lower(i.subject)=lower($9))
        AND ($10::uuid IS NULL OR i.family_id=$10)
        AND ($11::int IS NULL OR c.variant=$11)
        AND ($12::text IS NULL OR ($12='catalog')=(i.catalog_id IS NOT NULL))
        AND ($13::uuid IS NULL OR i.id>$13)
        AND ($15::uuid IS NULL OR EXISTS(SELECT 1 FROM item_learning_component z
          WHERE z.item_id=i.id AND z.component_id=$15))
        AND ($16::uuid IS NULL OR EXISTS(SELECT 1 FROM collection_item z
          WHERE z.item_id=i.id AND z.collection_id=$16))
        AND ($17 OR $16 IS NOT NULL OR NOT EXISTS(SELECT 1 FROM assessment_item newer
             WHERE newer.school_id=i.school_id AND newer.question_id=i.question_id
               AND newer.question_version>i.question_version))
        ORDER BY i.id LIMIT $14`,
    a.school,
    state,
    grade,
    itemType,
    standard,
    standardId,
    release,
    q,
    subject,
    familyId,
    variant,
    source,
    cursor,
    limit + 1,
    componentId,
    collectionId,
    includePrior,
  );
  return page(rows, limit);
}
export async function inspect_item(itemId: string, a: Actor): Promise<any> {
  let item: any, tags: any;
  a.resource = itemId;
  item = await a.db.fetchrow(
    BANK.replace(
      "{extra}",
      `, i.rubric,coalesce(i.presentation,c.presentation) AS presentation,
       jsonb_path_query_array(i.authoring, '$.widgets[*] ? (@.kind == "table")') AS source_tables`,
    ) + " AND i.id=$2",
    a.school,
    itemId,
  );
  if (!present(item)) {
    missing();
  }
  tags = await a.db.fetch(
    `SELECT t.release,t.standard_id AS "standardId",t.primary_alignment AS "primary",
        t.source_label AS "sourceLabel",t.review_status AS "reviewStatus",b.code AS "standardCode",
        CASE WHEN t.release='variant-labels-v1' THEN coalesce(k.kind,'unspecified')
            ELSE coalesce(k.kind,'standard') END AS kind
        FROM competency_def_association t JOIN assessment_item i ON i.id=t.item_id
        JOIN competency_definition b ON (b.id,b.release)=(t.standard_id,t.release)
        LEFT JOIN catalog_alignment k ON (k.catalog_id,k.release,k.standard_id)=(i.catalog_id,t.release,t.standard_id)
        WHERE t.school_id=$1 AND t.item_id=$2 ORDER BY t.primary_alignment DESC,t.standard_id`,
    a.school,
    itemId,
  );
  return { ...unpack(item), alignments: tags };
}
export async function catalog(
  a: Actor,
  state: any,
  grade: any,
  standard: any,
  itemType: any,
): Promise<any> {
  let data: any, standards: any;
  data = await a.db.fetch(
    `SELECT i.id,i.family_id AS "familyId",c.state,i.grade,c.variant,i.stem,
       i.item_type AS "itemType",c.review_status AS "reviewStatus",
       ARRAY(SELECT standard_id FROM competency_def_association WHERE item_id=i.id
         ORDER BY primary_alignment DESC,standard_id) AS "standardIds",
       ARRAY(SELECT source_label FROM competency_def_association WHERE item_id=i.id
         ORDER BY primary_alignment DESC,standard_id) AS labels` +
      VISIBLE +
      FILTERS +
      " AND c.id IS NOT NULL ORDER BY c.state DESC,length(i.grade),i.grade,i.family_id,c.variant",
    a.school,
    state,
    grade,
    itemType,
    standard,
    null,
    null,
    null,
  );
  standards = await a.db.fetch(
    `SELECT DISTINCT b.id,b.code,b.release,b.statement,t.kind
       FROM assessment_item i JOIN catalog_alignment t ON t.catalog_id=i.catalog_id
       JOIN competency_definition b ON (b.id,b.release)=(t.standard_id,t.release)
       WHERE i.school_id=$1 AND i.id=ANY($2::uuid[]) ORDER BY b.code,b.id`,
    a.school,
    data.map((r: any) => r.id),
  );
  return { data: data, standards: standards, nextCursor: null };
}
export async function preview_item(a: Actor, itemId: string): Promise<any> {
  let row: any;
  a.resource = itemId;
  row = await a.db.fetchrow(
    'SELECT i.id,i.item_type AS "itemType",i.stem,i.config,c.presentation' +
      VISIBLE +
      " AND c.id IS NOT NULL AND i.id=$2",
    a.school,
    itemId,
  );
  if (!present(row)) {
    missing();
  }
  return unpack(row);
}
