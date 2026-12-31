"""School-approved CASE standard identifiers for use in agent reports."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .auth import Actor, teaching
from .authoring import WriteKey, write
from .models import Limit, Page, Strict, Title, page

router = APIRouter(tags=["CASE standards"])
Identifier = Annotated[str, Field(min_length=1, max_length=256, pattern=r"^[^\s\x00]+$")]
URI = Annotated[str, Field(min_length=1, max_length=2048, pattern=r"^(https?://|urn:)[^\s\x00]+$")]


# Read only a projection of a CASE package. The provider may send other fields.
class CASEDocument(BaseModel):
    identifier: Identifier
    uri: URI
    title: Annotated[str, Field(min_length=1, max_length=1024, pattern=r"^[^\x00]+$")]


class CASEItem(BaseModel):
    identifier: Identifier
    uri: URI
    CFItemType: str | None = None
    humanCodingScheme: Title | None = None


class CASEPackage(BaseModel):
    CFDocument: CASEDocument
    CFItems: list[CASEItem] = Field(min_length=1, max_length=10000)
    CFAssociations: list[dict] = Field(max_length=30000)


class StandardPair(Strict):
    itemIdentifier: Identifier
    standardId: UUID
    associationIdentifier: Identifier | None = Field(
        None, description="Optional exactMatchOf to this standard UUID."
    )
    version: int | None = Field(
        None,
        ge=1,
        description="Supply the current crosswalk version only when correcting an existing link.",
    )


class CASEImport(Strict):
    release: Title
    package: CASEPackage
    mappings: list[StandardPair] = Field(min_length=1, max_length=200)


class CASEReceipt(Strict):
    documentIdentifier: str
    release: str
    accepted: int


class CASEMapping(Strict):
    id: UUID
    version: int
    release: str
    standardId: UUID
    standardCode: str
    documentIdentifier: str
    documentUri: str
    documentTitle: str
    itemIdentifier: str
    itemUri: str
    humanCodingScheme: str | None
    associationIdentifier: str | None


def validate_pairs(cmd):
    items = {item.identifier: item for item in cmd.package.CFItems}
    if len(items) != len(cmd.package.CFItems) or len(
        {p.itemIdentifier for p in cmd.mappings}
    ) != len(cmd.mappings):
        raise HTTPException(422, "CASE item identifiers must be distinct.")
    associations = {}
    for edge in cmd.package.CFAssociations:
        oid = edge.get("identifier")
        if isinstance(oid, str):
            if oid in associations:
                raise HTTPException(422, "Duplicate CASE association identifier.")
            associations[oid] = edge
    for pair in cmd.mappings:
        item = items.get(pair.itemIdentifier)
        if not item or (item.CFItemType or "").strip().lower() not in {
            "standard",
            "learning standard",
        }:
            raise HTTPException(422, "Only explicitly typed CASE standards may be mapped.")
        if pair.associationIdentifier:
            edge = associations.get(pair.associationIdentifier, {})
            left, right = edge.get("originNodeURI"), edge.get("destinationNodeURI")
            if not (
                isinstance(left, dict)
                and isinstance(right, dict)
                and edge.get("associationType") == "exactMatchOf"
                and (
                    (
                        left.get("identifier") == pair.itemIdentifier
                        and right.get("identifier") == str(pair.standardId)
                    )
                    or (
                        right.get("identifier") == pair.itemIdentifier
                        and left.get("identifier") == str(pair.standardId)
                    )
                )
            ):
                raise HTTPException(
                    422, "The referenced exactMatchOf must link the stated identifiers."
                )
    return items


@router.post("/standards/case/import")
async def import_case(a: Actor, cmd: CASEImport, key: WriteKey) -> CASEReceipt:
    """Admin only. Approve explicit CASE standard IDs for this school. No matches are inferred."""
    a.require("admin")

    async def work():
        items = validate_pairs(cmd)
        doc = cmd.package.CFDocument
        ids = {p.standardId for p in cmd.mappings}
        found = await a.db.fetchval(
            """SELECT count(*) FROM competency_definition
          WHERE release=$1 AND release<>'variant-labels-v1' AND id=ANY($2::uuid[])""",
            cmd.release,
            list(ids),
        )
        if found != len(ids):
            raise HTTPException(422, "Choose installed standards in the specified release.")
        for pair in sorted(cmd.mappings, key=lambda p: p.itemIdentifier):
            item = items[pair.itemIdentifier]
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
            ]
            if pair.version is None:
                saved = await a.db.fetchval(
                    """INSERT INTO school_case_standard
                   (school_id,approved_by,release,standard_id,document_identifier,document_uri,document_title,
                    item_identifier,item_uri,item_code,association_identifier)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id""",
                    *params,
                )
            else:
                saved = await a.db.fetchval(
                    """UPDATE school_case_standard SET approved_by=$2,
                   standard_id=$4,document_uri=$6,document_title=$7,item_uri=$9,item_code=$10,
                   association_identifier=$11,version=version+1
                   WHERE school_id=$1 AND release=$3 AND document_identifier=$5 AND item_identifier=$8
                     AND version=$12 RETURNING id""",
                    *params,
                    pair.version,
                )
            if not saved:
                raise HTTPException(
                    409, "Read the CASE crosswalk and provide the current version for corrections."
                )
        a.resource = a.school
        return CASEReceipt(
            documentIdentifier=doc.identifier, release=cmd.release, accepted=len(cmd.mappings)
        )

    return await write(a, key, "case-import", cmd.model_dump(), work)


@router.get("/standards/case/crosswalk")
async def case_crosswalk(
    a: Actor,
    release: Title | None = None,
    standardId: UUID | None = None,
    documentIdentifier: Identifier | None = None,
    itemIdentifier: Identifier | None = None,
    cursor: UUID | None = None,
    limit: Limit = 50,
) -> Page[CASEMapping]:
    """Look up this school's approved CASE IDs in either direction, including release and source URI."""
    if a.role != "admin":
        await teaching(a)
    rows = await a.db.fetch(
        """SELECT c.id,c.version,c.release,c.standard_id AS "standardId",d.code AS "standardCode",
          c.document_identifier AS "documentIdentifier",c.document_uri AS "documentUri",c.document_title AS "documentTitle",
          c.item_identifier AS "itemIdentifier",c.item_uri AS "itemUri",c.item_code AS "humanCodingScheme",
          c.association_identifier AS "associationIdentifier"
        FROM school_case_standard c JOIN competency_definition d ON (c.release,c.standard_id)=(d.release,d.id)
        WHERE c.school_id=$1 AND ($2::text IS NULL OR c.release=$2) AND ($3::uuid IS NULL OR c.standard_id=$3)
          AND ($4::text IS NULL OR c.document_identifier=$4) AND ($5::text IS NULL OR c.item_identifier=$5)
          AND ($6::uuid IS NULL OR c.id>$6) ORDER BY c.id LIMIT $7""",
        a.school,
        release,
        standardId,
        documentIdentifier,
        itemIdentifier,
        cursor,
        limit + 1,
    )
    return page(rows, limit)
