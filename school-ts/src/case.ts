import {
  type Actor,
  type Context,
  fail,
  present,
  same,
  page,
  unique,
  contains,
  toList,
  lengthOf,
  teaching,
  isObject,
} from "./core.ts";
import { write } from "./authoring.ts";
function validate_pairs(cmd: any): any {
  let associations: any,
    edge: any,
    item: any,
    items: any,
    left: any,
    oid: any,
    right: any;
  items = Object.fromEntries(
    cmd.package.CFItems.map((item: any) => [item.identifier, item]),
  );
  if (
    present(
      !same(lengthOf(items), lengthOf(cmd.package.CFItems)) ||
        !same(
          lengthOf(unique(cmd.mappings.map((p: any) => p.itemIdentifier))),
          lengthOf(cmd.mappings),
        ),
    )
  ) {
    fail(422, "CASE item identifiers must be distinct.");
  }
  associations = Object.create(null);
  for (const edge of cmd.package.CFAssociations) {
    oid = edge?.["identifier"] ?? null;
    if (present(typeof oid === "string")) {
      if (present(contains(associations, oid))) {
        fail(422, "Duplicate CASE association identifier.");
      }
      associations[oid] = edge;
    }
  }
  for (const pair of cmd.mappings) {
    item = items?.[pair.itemIdentifier] ?? null;
    if (
      present(
        !present(item) ||
          !contains(
            ["standard", "learning standard"],
            (item.CFItemType || "").trim().toLowerCase(),
          ),
      )
    ) {
      fail(422, "Only explicitly typed CASE standards may be mapped.");
    }
    if (present(pair.associationIdentifier)) {
      edge = associations?.[pair.associationIdentifier] ?? {};
      [left, right] = [
        edge?.["originNodeURI"] ?? null,
        edge?.["destinationNodeURI"] ?? null,
      ];
      if (
        !present(
          isObject(left) &&
            isObject(right) &&
            same(edge?.["associationType"] ?? null, "exactMatchOf") &&
            ((same(left?.["identifier"] ?? null, pair.itemIdentifier) &&
              same(right?.["identifier"] ?? null, String(pair.standardId))) ||
              (same(right?.["identifier"] ?? null, pair.itemIdentifier) &&
                same(left?.["identifier"] ?? null, String(pair.standardId)))),
        )
      ) {
        fail(
          422,
          "The referenced exactMatchOf must link the stated identifiers.",
        );
      }
    }
  }
  return items;
}
export async function import_case(
  a: Actor,
  cmd: any,
  key: string,
): Promise<any> {
  let doc: any,
    found: any,
    ids: any,
    item: any,
    items: any,
    params: any,
    saved: any;
  a.require("admin");
  async function work(): Promise<any> {
    let doc: any,
      found: any,
      ids: any,
      item: any,
      items: any,
      params: any,
      saved: any;
    items = validate_pairs(cmd);
    doc = cmd.package.CFDocument;
    ids = unique(cmd.mappings.map((p: any) => p.standardId));
    found = await a.db.fetchval(
      `SELECT count(*) FROM competency_definition
          WHERE release=$1 AND release<>'variant-labels-v1' AND id=ANY($2::uuid[])`,
      cmd.release,
      toList(ids),
    );
    if (present(!same(found, lengthOf(ids)))) {
      fail(422, "Choose installed standards in the specified release.");
    }
    for (const pair of [...cmd.mappings].sort((x, y) =>
      x.itemIdentifier.localeCompare(y.itemIdentifier),
    )) {
      item = items[pair.itemIdentifier];
      params = [
        a.school,
        a.person,
        cmd.release,
        pair.standardId,
        doc.identifier,
        doc.uri,
        doc.title,
        item.identifier,
        item.uri,
        item.humanCodingScheme,
        pair.associationIdentifier,
      ];
      if (present(pair.version == null)) {
        saved = await a.db.fetchval(
          `INSERT INTO school_case_standard
                   (school_id,approved_by,release,standard_id,document_identifier,document_uri,document_title,
                    item_identifier,item_uri,item_code,association_identifier)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
          ...params,
        );
      } else {
        saved = await a.db.fetchval(
          `UPDATE school_case_standard SET approved_by=$2,
                   standard_id=$4,document_uri=$6,document_title=$7,item_uri=$9,item_code=$10,
                   association_identifier=$11,version=version+1
                   WHERE school_id=$1 AND release=$3 AND document_identifier=$5 AND item_identifier=$8
                     AND version=$12 RETURNING id`,
          ...params,
          pair.version,
        );
      }
      if (!present(saved)) {
        fail(
          409,
          "Read the CASE crosswalk and provide the current version for corrections.",
        );
      }
    }
    a.resource = a.school;
    return {
      documentIdentifier: doc.identifier,
      release: cmd.release,
      accepted: lengthOf(cmd.mappings),
    };
  }
  return await write(a, key, "case-import", cmd, work);
}
export async function case_crosswalk(
  a: Actor,
  release: any,
  standardId: any,
  documentIdentifier: any,
  itemIdentifier: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  if (present(!same(a.role, "admin"))) {
    await teaching(a);
  }
  rows = await a.db.fetch(
    `SELECT c.id,c.version,c.release,c.standard_id AS "standardId",d.code AS "standardCode",
          c.document_identifier AS "documentIdentifier",c.document_uri AS "documentUri",c.document_title AS "documentTitle",
          c.item_identifier AS "itemIdentifier",c.item_uri AS "itemUri",c.item_code AS "humanCodingScheme",
          c.association_identifier AS "associationIdentifier"
        FROM school_case_standard c JOIN competency_definition d ON (c.release,c.standard_id)=(d.release,d.id)
        WHERE c.school_id=$1 AND ($2::text IS NULL OR c.release=$2) AND ($3::uuid IS NULL OR c.standard_id=$3)
          AND ($4::text IS NULL OR c.document_identifier=$4) AND ($5::text IS NULL OR c.item_identifier=$5)
          AND ($6::uuid IS NULL OR c.id>$6) ORDER BY c.id LIMIT $7`,
    a.school,
    release,
    standardId,
    documentIdentifier,
    itemIdentifier,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
