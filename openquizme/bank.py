from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from .auth import Teacher, missing
from .catalog import unpack
from .models import (
    BankItem,
    Catalog,
    Delivery,
    Item,
    ItemType,
    Limit,
    Page,
    Standard,
    StandardDetail,
    page,
)

router = APIRouter(tags=["Standards and item bank"])

STANDARD = """SELECT d.id,d.release,d.code,f.jurisdiction,f.subject,d.statement,d.attribution,d.license
FROM competency_definition d JOIN competency_framework f
ON (f.release,f.id)=(d.release,d.framework_id)"""


@router.get("/standards")
async def standards(
    a: Teacher,
    subject: str | None = None,
    jurisdiction: str | None = None,
    code: str | None = None,
    release: str | None = None,
    cursor: str | None = None,
    limit: Limit = 50,
) -> Page[Standard]:
    """Find an exact publisher code and pin its framework release before traversing links."""
    rows = await a.db.fetch(
        STANDARD
        + """
        WHERE d.id<>'00000000-0000-0000-0000-000000000001'
          AND ($1::text IS NULL OR lower(f.subject)=lower($1))
          AND ($2::text IS NULL OR lower(f.jurisdiction)=lower($2))
          AND ($3::text IS NULL OR lower(d.code)=lower($3)) AND ($4::text IS NULL OR d.release=$4)
          AND ($5::text IS NULL OR d.release||'/'||d.id::text > $5)
        ORDER BY d.release||'/'||d.id::text LIMIT $6""",
        subject,
        jurisdiction,
        code,
        release,
        cursor,
        limit + 1,
    )
    return {
        "data": rows[:limit],
        "nextCursor": f"{rows[limit - 1]['release']}/{rows[limit - 1]['id']}"
        if len(rows) > limit
        else None,
    }


@router.get("/standards/{standardId}")
async def standard(standardId: UUID, release: str, a: Teacher) -> StandardDetail:
    """Return separate crosswalk and incoming prerequisite links. Similarity alone never implies prerequisite."""
    a.resource = standardId
    d = await a.db.fetchrow(
        STANDARD
        + " WHERE d.id=$1 AND d.release=$2 AND d.id<>'00000000-0000-0000-0000-000000000001'",
        standardId,
        release,
    )
    if not d:
        raise missing()
    links = await a.db.fetch(
        """SELECT CASE WHEN l.relation='buildsTowards' THEN 'hasPrerequisite'
        ELSE l.relation END AS relation,d.id AS "targetId",d.code,l.similarity
        FROM standard_link l JOIN competency_definition d ON d.release=l.release AND
          ((l.relation='buildsTowards' AND l.origin=d.id AND l.destination=$1)
           OR (l.relation='hasStandardAlignment' AND l.origin=$1 AND l.destination=d.id))
        WHERE l.release=$2 ORDER BY d.code,d.id""",
        standardId,
        release,
    )
    return {**d, "links": links}


VISIBLE = """
    FROM assessment_item i JOIN competency_def_association k ON k.item_id=i.id AND k.primary_alignment
    JOIN competency_definition d ON (d.id,d.release)=(k.standard_id,k.release)
    LEFT JOIN catalog_item c ON c.id=i.catalog_id
    WHERE i.school_id=$1 AND i.published AND coalesce(c.published,true)
      AND k.review_status IN ('approved','demo')"""
BANK = (
    """SELECT i.id,i.family_id AS "familyId",i.passage_id AS "passageId", i.subject,i.grade,i.item_type AS "itemType",i.stem,
    i.config, i.rights, k.release, k.standard_id AS "primaryStandardId", d.code AS "standardCode",
    coalesce(c.review_status,k.review_status) AS "reviewStatus",c.state,c.variant,
    ARRAY(SELECT b.code FROM competency_def_association t JOIN competency_definition b
      ON (b.id,b.release)=(t.standard_id,t.release) WHERE t.item_id=i.id
      ORDER BY t.primary_alignment DESC,t.standard_id) AS "standardCodes" {extra}"""
    + VISIBLE
)

FILTERS = """
    AND ($2::text IS NULL OR c.state=upper($2)) AND ($3::text IS NULL OR i.grade=$3)
    AND ($4::text IS NULL OR i.item_type=$4)
    AND EXISTS (SELECT 1 FROM competency_def_association t JOIN competency_definition b
        ON (b.id,b.release)=(t.standard_id,t.release) WHERE t.item_id=i.id
        AND ($5::text IS NULL OR lower(t.source_label)=lower($5) OR lower(b.code)=lower($5)
            OR b.id::text=$5)
        AND ($6::uuid IS NULL OR t.standard_id=$6) AND ($7::text IS NULL OR t.release=$7)
        AND ($8::text IS NULL OR strpos(lower(i.stem),lower($8))>0
             OR strpos(lower(concat_ws(' ',b.code,t.source_label,b.statement)),lower($8))>0))"""


@router.get("/items", response_model_exclude_unset=True)
async def item_bank(
    a: Teacher,
    subject: str | None = None,
    state: str | None = None,
    grade: str | None = None,
    itemType: ItemType | None = None,
    standard: str | None = None,
    standardId: UUID | None = None,
    release: str | None = None,
    familyId: UUID | None = None,
    variant: int | None = Query(None, ge=1),
    source: Literal["school", "catalog"] | None = None,
    q: str | None = Query(None, max_length=160),
    componentId: UUID | None = None,
    collectionId: UUID | None = None,
    includePrior: bool = False,
    cursor: UUID | None = None,
    limit: Limit = 50,
) -> Page[Item]:
    """Search published items by state, grade, type, family, text or any alignment.

    standard accepts a publisher code, source label or UUID. Use source=school for
    local questions only, catalog for installed packs, or omit it for both.
    """
    rows = await a.db.fetch(
        BANK.format(extra="")
        + FILTERS
        + """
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
        ORDER BY i.id LIMIT $14""",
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
    )
    return page(rows, limit)


@router.get("/items/{itemId}", response_model_exclude_unset=True)
async def inspect_item(itemId: UUID, a: Teacher) -> BankItem:
    """Read a full published revision including layout, rubric and alignments. Teacher or approved agent only."""
    a.resource = itemId
    item = await a.db.fetchrow(
        BANK.format(
            extra=""", i.rubric,coalesce(i.presentation,c.presentation) AS presentation,
            jsonb_path_query_array(i.authoring, '$.widgets[*] ? (@.kind == "table")') AS source_tables"""
        )
        + " AND i.id=$2",
        a.school,
        itemId,
    )
    if not item:
        raise missing()
    tags = await a.db.fetch(
        """SELECT t.release,t.standard_id AS "standardId",t.primary_alignment AS "primary",
        t.source_label AS "sourceLabel",t.review_status AS "reviewStatus",b.code AS "standardCode",
        CASE WHEN t.release='variant-labels-v1' THEN coalesce(k.kind,'unspecified')
            ELSE coalesce(k.kind,'standard') END AS kind
        FROM competency_def_association t JOIN assessment_item i ON i.id=t.item_id
        JOIN competency_definition b ON (b.id,b.release)=(t.standard_id,t.release)
        LEFT JOIN catalog_alignment k ON (k.catalog_id,k.release,k.standard_id)=(i.catalog_id,t.release,t.standard_id)
        WHERE t.school_id=$1 AND t.item_id=$2 ORDER BY t.primary_alignment DESC,t.standard_id""",
        a.school,
        itemId,
    )
    return {**unpack(item), "alignments": tags}


@router.get("/catalog")
async def catalog(
    a: Teacher,
    state: str | None = None,
    grade: str | None = None,
    standard: str | None = None,
    itemType: Annotated[ItemType | None, Query(alias="type")] = None,
) -> Catalog:
    """Compact assignment picker index of active school packs, without scoring keys."""
    data = await a.db.fetch(
        """SELECT i.id,i.family_id AS "familyId",c.state,i.grade,c.variant,i.stem,
       i.item_type AS "itemType",c.review_status AS "reviewStatus",
       ARRAY(SELECT standard_id FROM competency_def_association WHERE item_id=i.id
         ORDER BY primary_alignment DESC,standard_id) AS "standardIds",
       ARRAY(SELECT source_label FROM competency_def_association WHERE item_id=i.id
         ORDER BY primary_alignment DESC,standard_id) AS labels"""
        + VISIBLE
        + FILTERS
        + " AND c.id IS NOT NULL ORDER BY c.state DESC,length(i.grade),i.grade,i.family_id,c.variant",
        a.school,
        state,
        grade,
        itemType,
        standard,
        None,
        None,
        None,
    )
    standards = await a.db.fetch(
        """SELECT DISTINCT b.id,b.code,b.release,b.statement,t.kind
       FROM assessment_item i JOIN catalog_alignment t ON t.catalog_id=i.catalog_id
       JOIN competency_definition b ON (b.id,b.release)=(t.standard_id,t.release)
       WHERE i.school_id=$1 AND i.id=ANY($2::uuid[]) ORDER BY b.code,b.id""",
        a.school,
        [r["id"] for r in data],
    )
    return {"data": data, "standards": standards, "nextCursor": None}


@router.get("/catalog/{itemId}", response_model_exclude_unset=True)
async def preview_item(a: Teacher, itemId: UUID) -> Delivery:
    """Render one installed variant without returning its scoring key."""
    a.resource = itemId
    row = await a.db.fetchrow(
        """SELECT i.id,i.item_type AS "itemType",i.stem,i.config,c.presentation"""
        + VISIBLE
        + " AND c.id IS NOT NULL AND i.id=$2",
        a.school,
        itemId,
    )
    if not row:
        raise missing()
    return unpack(row)
