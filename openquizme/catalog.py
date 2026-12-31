"""Import trusted, operator-supplied practice content. Never accept uploads over HTTP."""

import base64
import gzip
import json

from .db import ROOT
from .math_render import is_math_subject, render_widget
from .models import Delivery
from .scoring import score


def unpack(row):
    result = dict(row)
    if result.get("passageId") is None:
        result.pop("passageId", None)
    source_tables = result.pop("source_tables", None)
    presentation = result.pop("presentation", None)
    if presentation:
        result["layout"] = json.loads(
            gzip.decompress(base64.b64decode(presentation, validate=True))
        )
        if source_tables:
            stack = is_math_subject(result.get("subject"))
            tables = iter(source_tables)
            body = result["layout"]["body"]
            for i, node in enumerate(body):
                if (
                    node[0] == "div"
                    and len(node) > 2
                    and node[2][0] == "table"
                    and (widget := next(tables, None))
                ):
                    body[i] = render_widget(widget, stack)
    return result


# Column lists are fixed in source. All operator data is bound as a parameter.
_COLUMNS = {
    "competency_framework": "release,id,subject,jurisdiction,title",
    "competency_definition": "release,id,framework_id,code,statement,license,attribution",
    "catalog_item": "id,family_id,variant_id,variant,state,grade,item_type,stem,config,rubric,presentation,review_status",
    "catalog_alignment": "catalog_id,release,standard_id,source_label,kind,primary_alignment",
}


def validate_pack(pack):
    primary = set()
    ids = {q["id"] for q in pack["catalog_item"]}
    if not ids or len(ids) != len(pack["catalog_item"]):
        raise ValueError("Empty pack or duplicate question ID")
    for link in pack["catalog_alignment"]:
        item_id = link["catalog_id"]
        if item_id not in ids or (link["primary_alignment"] and item_id in primary):
            raise ValueError("Invalid question alignment")
        if link["primary_alignment"]:
            primary.add(item_id)
    if primary != ids:
        raise ValueError("Missing primary alignment")
    for q in pack["catalog_item"]:
        delivery = Delivery.model_validate(
            unpack(
                {
                    "id": q["id"],
                    "itemType": q["item_type"],
                    "stem": q["stem"],
                    "config": q["config"],
                    "presentation": q["presentation"],
                }
            )
        )
        if not delivery.layout or not score(q["item_type"], q["config"], q["rubric"], q["rubric"]):
            raise ValueError("Invalid question display or scoring key")
        for order, group in (("order", "options"), ("targetOrder", "targets")):
            cfg = q["config"]
            if group not in cfg:
                continue
            keys = cfg[group].keys()
            if len(cfg[order]) != len(keys) or set(cfg[order]) != keys:
                raise ValueError("Invalid response order")
            rendered = getattr(delivery.layout, group)
            if rendered is not None and rendered.keys() != keys:
                raise ValueError("Display labels do not match response controls")


async def import_bank(conn, school, path):
    """Add immutable revisions to one school, leaving previous assignments intact."""
    with gzip.open(path, "rb") as f:
        data = json.load(f)
    validate_pack(data)
    # Some packs reference the LC frameworks already present in the demo.
    graph = json.loads((ROOT / "examples/standards.json").read_text())
    data["competency_framework"].extend(
        dict(id=key, release=graph["release"], **v) for key, v in graph["frameworks"].items()
    )
    async with conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(746221957)")
        if not await conn.fetchval("SELECT id FROM organization WHERE id=$1 FOR SHARE", school):
            raise ValueError("Unknown school ID")
        for table, fields in _COLUMNS.items():
            records = data[table]
            for i in range(0, len(records), 500):
                batch = records[i : i + 500]
                src = f"jsonb_populate_recordset(NULL::{table},$1::jsonb)"
                await conn.execute(
                    f"INSERT INTO {table} ({fields}) SELECT {fields} FROM {src} ON CONFLICT DO NOTHING",
                    batch,
                )
                if table.startswith("catalog_"):
                    # A second import can reuse the same immutable revision, never replace it.
                    mismatch = await conn.fetchval(
                        f"SELECT EXISTS(SELECT {fields} FROM {src} EXCEPT SELECT {fields} FROM {table})",
                        batch,
                    )
                    if mismatch:
                        raise ValueError("Conflicting catalog revision. Issue a new revision ID.")
        ids = [q["id"] for q in data["catalog_item"]]
        if await conn.fetchval(
            """SELECT EXISTS(SELECT 1 FROM catalog_alignment
             WHERE catalog_id=ANY($1::uuid[]) GROUP BY catalog_id HAVING count(*)>0
             AND count(*) FILTER(WHERE primary_alignment)<>1)""",
            ids,
        ):
            raise ValueError("Invalid primary alignment")
        new = await conn.fetch(
            """INSERT INTO assessment_item
               (school_id,catalog_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published)
               SELECT $1,c.id,c.family_id,'Mathematics',c.grade,c.item_type,c.stem,c.config,c.rubric,
                  'Practice variant · separate content rights',true
               FROM catalog_item c WHERE c.id=ANY($2::uuid[]) AND c.published
               ON CONFLICT (school_id,catalog_id) DO NOTHING RETURNING id""",
            school,
            ids,
        )
        await conn.execute(
            """INSERT INTO competency_def_association
               (school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
               SELECT i.school_id,i.id,k.release,k.standard_id,k.primary_alignment,k.source_label,
                 CASE WHEN c.review_status='approved' THEN 'approved' ELSE 'demo' END
               FROM assessment_item i JOIN catalog_item c ON c.id=i.catalog_id
               JOIN catalog_alignment k ON k.catalog_id=c.id
               WHERE i.school_id=$1 AND i.catalog_id=ANY($2::uuid[]) ON CONFLICT DO NOTHING""",
            school,
            ids,
        )
        return len(new)
