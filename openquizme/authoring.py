"""School-owned content and immutable quiz revisions. Agents use the same routes as teachers."""

import base64
import gzip
import hashlib
import json
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import Field, model_validator

from .auth import Teacher, missing
from .bank import VISIBLE
from .math_render import Widget, is_math_subject, render_text, render_widget
from .models import (
    AlgebraConfig,
    ChoiceConfig,
    ItemType,
    Layout,
    Limit,
    MatchConfig,
    NumberConfig,
    Page,
    Passage,
    ResponseValue,
    Strict,
    TextConfig,
    Title,
    WritingConfig,
    page,
)
from .qti import read_qti, write_qti
from .scoring import score

router = APIRouter(tags=["Authoring"])
WriteKey = Annotated[
    str,
    Header(alias="Idempotency-Key", min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:-]+$"),
]
Text = Annotated[str, Field(min_length=1, max_length=8192, pattern=r"^[^\x00]*[^\s\x00][^\x00]*$")]
Refs = Annotated[list[UUID], Field(max_length=32)]
Items = Annotated[list[UUID], Field(max_length=100)]
UNALIGNED = UUID("00000000-0000-0000-0000-000000000001")
LABELS = "variant-labels-v1"


class Question(Strict):
    """A complete JSON source, including its private key. Use \\( x \\) for inline math."""

    subject: Title
    grade: Title = "Unspecified"
    stem: Text
    explanation: Text | None = None
    passageId: UUID | None = None
    widgets: list[Widget] = Field(default_factory=list, max_length=8)
    itemType: ItemType
    config: ChoiceConfig | MatchConfig | NumberConfig | AlgebraConfig | TextConfig | WritingConfig
    rubric: ResponseValue
    rights: Title = "School authored"
    release: Title | None = None
    standardIds: Refs = Field(
        default_factory=list, description="First listed is primary. Supply release."
    )
    componentIds: Refs = Field(
        default_factory=list, description="Learning Commons IDs. Supply release."
    )
    sourceLabels: list[Title] = Field(
        default_factory=list,
        max_length=32,
        description="Preserved labels without a verified standard relationship.",
    )
    sourceReference: Title | None = None

    @model_validator(mode="after")
    def validate_semantics(self):
        if (
            bool(self.standardIds or self.componentIds) != bool(self.release)
            or self.release == LABELS
        ):
            raise ValueError("Use a graph release only when tagging standards or components.")
        for ids in (self.standardIds, self.componentIds):
            if len(set(ids)) != len(ids):
                raise ValueError("Duplicate alignment")
        cfg = self.config
        if self.itemType == "WrittenResponse":
            if (
                not isinstance(cfg, WritingConfig)
                or not isinstance(self.rubric, str)
                or not self.rubric.strip()
            ):
                raise ValueError("Provide a private rubric and maximum points.")
            return self
        if self.itemType in ("MultipleChoice", "MultipleResponse"):
            if not isinstance(cfg, ChoiceConfig) or not 1 <= cfg.min <= cfg.max <= len(cfg.options):
                raise ValueError("Invalid choice limits")
            if (self.itemType == "MultipleChoice") != (cfg.max == 1) or len(cfg.options) < 2:
                raise ValueError("Check the number of choices.")
        elif self.itemType == "Matching":
            if not isinstance(cfg, MatchConfig) or not cfg.targets or not cfg.options:
                raise ValueError("Invalid matching controls")
        elif not isinstance(cfg, (NumberConfig, AlgebraConfig, TextConfig)):
            raise ValueError("Invalid text entry")
        if isinstance(cfg, NumberConfig) and (len(cfg.unit) > 120 or len(cfg.forms) > 4):
            raise ValueError("Invalid form or unit")
        for field, order in (("options", "order"), ("targets", "targetOrder")):
            choices = getattr(cfg, field, None)
            if choices is None:
                continue
            if len(choices) > 100 or any(
                not key.strip() or len(key) > 64 or not value.strip() or len(value) > 1024
                for key, value in choices.items()
            ):
                raise ValueError("Invalid option or target")
            given = getattr(cfg, order)
            if given is None:
                setattr(cfg, order, list(choices))
            elif len(given) != len(choices) or set(given) != choices.keys():
                raise ValueError("Response order must list every key exactly once")
        try:
            if not score(
                self.itemType,
                cfg.model_dump(exclude_none=True),
                self.rubric,
                self.rubric[0]
                if isinstance(cfg, TextConfig) and isinstance(self.rubric, list) and self.rubric
                else self.rubric,
            ):
                raise ValueError()
        except (
            ValueError,
            ZeroDivisionError,
            TypeError,
            ArithmeticError,
            AttributeError,
            KeyError,
        ):
            raise ValueError("Invalid scoring key") from None
        if "\\u0000" in self.model_dump_json():
            raise ValueError("Invalid text character")
        return self


class Component(Strict):
    id: UUID
    release: str
    description: str
    attribution: str
    license: str
    standardIds: list[UUID]
    standardCodes: list[str]


def scoring_warnings(config):
    if config.get("input") == "algebra" and config.get("mode") == "equation":
        return [
            (
                "Equation scoring accepts any equation with the same solutions. "
                "Copying the original equation can earn full credit. For a solve question, "
                "ask for the value of the unknown and use a number answer."
            )
        ]
    return []


class Preview(Strict):
    warnings: list[str] = Field(default_factory=list)
    passageId: UUID | None = None
    itemType: ItemType
    stem: str
    config: ChoiceConfig | MatchConfig | NumberConfig | AlgebraConfig | TextConfig | WritingConfig
    layout: Layout


class Revision(Strict):
    warnings: list[str] = Field(default_factory=list)
    itemId: UUID
    questionId: UUID
    version: int
    familyId: UUID
    standardIds: list[UUID]
    componentIds: list[UUID]


class QuestionDetail(Revision):
    definition: Question | None
    copiedFrom: UUID | None


class Selection(Strict):
    title: Title
    itemIds: Items = Field(default_factory=list)

    @model_validator(mode="after")
    def unique(self):
        if len(set(self.itemIds)) != len(self.itemIds):
            raise ValueError("Duplicate question revisions")
        return self


class CollectionUpdate(Selection):
    version: int = Field(ge=1)


class Collection(CollectionUpdate):
    id: UUID
    authorId: UUID


class QuizSource(Selection):
    itemIds: list[UUID] = Field(min_length=1, max_length=100)


class QuizEdit(QuizSource):
    version: int = Field(ge=1)


class Quiz(QuizEdit):
    quizId: UUID
    quizRevisionId: UUID
    authorId: UUID


async def write(a, key, action, payload, work):
    """Save and replay the exact receipt after a successful write in this transaction."""
    encoded = json.dumps(
        [action, payload], default=str, sort_keys=True, separators=(",", ":")
    ).encode()
    digest = hashlib.sha256(encoded).digest()
    await a.db.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text,872399))", f"{a.credential}/{key}"
    )
    prior = await a.db.fetchrow(
        """SELECT request_hash,result FROM content_write
                  WHERE credential_id=$1 AND request_key=$2""",
        a.credential,
        key,
    )
    if prior:
        if prior["request_hash"] != digest:
            raise HTTPException(409, "Key already used for a different content operation.")
        return prior["result"]
    result = await work()
    await a.db.execute(
        "INSERT INTO content_write VALUES($1,$2,$3,$4)",
        a.credential,
        key,
        digest,
        result.model_dump(mode="json"),
    )
    return result


@router.get("/components")
async def learning_components(
    a: Teacher,
    release: str | None = None,
    standardId: UUID | None = None,
    q: str | None = Query(None, max_length=160),
    cursor: str | None = None,
    limit: Limit = 50,
) -> Page[Component]:
    """Search installed Learning Commons components. Results include all installed supports links."""
    rows = await a.db.fetch(
        """SELECT c.id,c.release,c.description,c.attribution,c.license,
          array_agg(t.standard_id ORDER BY d.code,d.id) AS "standardIds",
          array_agg(d.code ORDER BY d.code,d.id) AS "standardCodes"
        FROM learning_component c JOIN component_support t ON (c.release,c.id)=(t.release,t.component_id)
        JOIN competency_definition d ON (d.release,d.id)=(t.release,t.standard_id)
        WHERE ($1::text IS NULL OR c.release=$1)
          AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM component_support s WHERE
              (s.release,s.component_id,s.standard_id)=(c.release,c.id,$2)))
          AND ($3::text IS NULL OR strpos(lower(c.description),lower($3))>0 OR c.id::text=$3)
          AND ($4::text IS NULL OR c.release||'/'||c.id::text>$4)
        GROUP BY c.release,c.id ORDER BY c.release||'/'||c.id::text LIMIT $5""",
        release,
        standardId,
        q,
        cursor,
        limit + 1,
    )
    return {
        "data": rows[:limit],
        "nextCursor": f"{rows[limit - 1]['release']}/{rows[limit - 1]['id']}"
        if len(rows) > limit
        else None,
    }


class PassageId(Strict):
    id: UUID


class PassageDetail(Passage, PassageId):
    pass


@router.post("/passages", status_code=201)
async def create_passage(a: Teacher, cmd: Passage, key: WriteKey) -> PassageId:
    """Save one reading in this school. Set passageId on every question in the set."""

    async def work():
        passage = await a.db.fetchval(
            "INSERT INTO reading_passage(school_id,author_id,title,body) VALUES($1,$2,$3,$4) RETURNING id",
            a.school,
            a.person,
            cmd.title,
            cmd.text,
        )
        return PassageId(id=passage)

    return await write(a, key, "passage", cmd.model_dump(), work)


@router.get("/passages/{passageId}")
async def get_passage(a: Teacher, passageId: UUID) -> PassageDetail:
    """Read a shared text by ID within this school."""
    row = await a.db.fetchrow(
        "SELECT id,title,body AS text FROM reading_passage WHERE school_id=$1 AND id=$2",
        a.school,
        passageId,
    )
    if not row:
        raise missing()
    return PassageDetail(**row)


async def align(a, cmd):
    if cmd.passageId:
        await get_passage(a, cmd.passageId)
    if not cmd.release:
        return []
    rows = await a.db.fetch(
        """SELECT d.id,d.code,s.component_id
        FROM competency_definition d
        JOIN competency_framework f ON (f.release,f.id)=(d.release,d.framework_id)
        LEFT JOIN component_support s ON (s.release,s.standard_id)=(d.release,d.id)
             AND s.component_id=ANY($3::uuid[])
        WHERE d.release=$1 AND (d.id=ANY($2::uuid[]) OR s.component_id IS NOT NULL)
            AND lower(f.subject)=lower($4)
        ORDER BY array_position($2,d.id) NULLS LAST, f.jurisdiction='Multi-State' DESC,d.code,d.id""",
        cmd.release,
        cmd.standardIds,
        cmd.componentIds,
        cmd.subject,
    )
    hits = {r["component_id"] for r in rows if r["component_id"]}
    if set(cmd.componentIds) != hits or set(cmd.standardIds) - {r["id"] for r in rows}:
        raise HTTPException(422, "Unknown alignment for this subject and release.")
    if (
        hits
        and cmd.standardIds
        and not any(r["id"] == cmd.standardIds[0] and r["component_id"] for r in rows)
    ):
        raise HTTPException(422, "The primary standard must be supported by a selected component.")
    return list({r["id"]: r["code"] for r in rows}.items())


def render(cmd):
    try:
        cfg = cmd.config.model_dump(exclude_none=True)
        stack = is_math_subject(cmd.subject)
        layout = {"body": [["p", {}, *render_text(cmd.stem, stack)]]}
        for widget in cmd.widgets:
            layout["body"].append(render_widget(widget, stack))
        for group in ("options", "targets"):
            if group in cfg:
                layout[group] = {k: render_text(v, stack) for k, v in cfg[group].items()}
        if len(json.dumps(layout)) > 1_500_000:
            raise HTTPException(422, "Question layout is too large.")
        return layout
    except (ValueError, ArithmeticError) as exc:
        raise HTTPException(422, "Invalid mathematical notation or widget parameters.") from exc


@router.post("/questions/preview", response_model_exclude_none=True)
async def preview_question(a: Teacher, cmd: Question) -> Preview:
    """Validate a proposed question and preview the student-facing presentation without saving."""
    await align(a, cmd)
    return Preview(
        passageId=cmd.passageId,
        itemType=cmd.itemType,
        stem=cmd.stem,
        config=cmd.config,
        layout=render(cmd),
        warnings=scoring_warnings(cmd.config.model_dump()),
    )


async def fetch_source(a, item_id):
    row = await a.db.fetchrow(
        """SELECT i.*,
         coalesce(i.presentation,c.presentation) AS display
         FROM assessment_item i LEFT JOIN catalog_item c ON c.id=i.catalog_id
         WHERE i.school_id=$1 AND i.id=$2 AND i.published AND coalesce(c.published,true)
         AND EXISTS(SELECT 1 FROM competency_def_association k WHERE k.item_id=i.id
          AND k.primary_alignment AND k.review_status IN ('approved','demo'))""",
        a.school,
        item_id,
    )
    if not row:
        raise missing()
    return row


async def receipt(a, item_id):
    row = await a.db.fetchrow(
        """SELECT i.config,i.id AS "itemId",i.question_id AS "questionId",
          i.family_id AS "familyId",i.question_version AS version,
          ARRAY(SELECT t.standard_id FROM competency_def_association t WHERE t.item_id=i.id
           AND t.release<>$3 ORDER BY t.primary_alignment DESC,t.standard_id) AS "standardIds",
          ARRAY(SELECT c.component_id FROM item_learning_component c WHERE c.item_id=i.id
           ORDER BY c.component_id) AS "componentIds"
         FROM assessment_item i WHERE i.school_id=$1 AND i.id=$2""",
        a.school,
        item_id,
        LABELS,
    )
    result = dict(row)
    result["warnings"] = scoring_warnings(result.pop("config"))
    return Revision.model_validate(result)


@router.get("/questions/{itemId}", response_model_exclude_none=True)
async def question_revision(a: Teacher, itemId: UUID) -> QuestionDetail:
    """Read the editable JSON source of a locally authored revision, including its private key."""
    a.resource = itemId
    row = await fetch_source(a, itemId)
    if not row["question_id"]:
        raise missing()
    return QuestionDetail(
        **(await receipt(a, itemId)).model_dump(),
        definition=row["authoring"],
        copiedFrom=row["copied_from"],
    )


async def publish(a, cmd, *, prior=None):
    pairs = await align(a, cmd)
    layout = render(cmd)
    display = base64.b64encode(gzip.compress(json.dumps(layout).encode(), mtime=0)).decode()
    if prior:
        if prior["author_id"] != a.person:
            raise HTTPException(403, "Only the question author may revise it. Make a copy instead.")
        family_id = prior["family_id"]
        question_id = prior["question_id"]
        version = prior["question_version"] + 1
    else:
        family_id, question_id, version = uuid4(), uuid4(), 1
    item_id = await a.db.fetchval(
        """INSERT INTO assessment_item
       (school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published,
        presentation,question_id,question_version,author_id,authoring,passage_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (school_id,question_id,question_version) DO NOTHING RETURNING id""",
        a.school,
        family_id,
        cmd.subject,
        cmd.grade,
        cmd.itemType,
        cmd.stem,
        cmd.config.model_dump(exclude_none=True),
        cmd.rubric,
        cmd.rights,
        display,
        question_id,
        version,
        a.person,
        cmd.model_dump(mode="json", exclude_none=True),
        cmd.passageId,
    )
    if not item_id:
        raise HTTPException(409, "A newer question revision already exists.")
    await a.db.executemany(
        """INSERT INTO competency_def_association
       (school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
       VALUES($1,$2,$3,$4,$5,$6,'approved')""",
        [
            (a.school, item_id, cmd.release or LABELS, sid, n == 0, code)
            for n, (sid, code) in enumerate(pairs or [(UNALIGNED, "Unaligned")])
        ],
    )
    await a.db.executemany(
        """INSERT INTO item_learning_component
       (school_id,item_id,release,component_id) VALUES($1,$2,$3,$4)""",
        [(a.school, item_id, cmd.release, cid) for cid in cmd.componentIds],
    )
    a.resource = item_id
    return await receipt(a, item_id)


@router.post("/questions", status_code=201)
async def create_question(a: Teacher, cmd: Question, key: WriteKey) -> Revision:
    """Publish a school question. Its immutable itemId can be assigned or included in a quiz."""
    return await write(a, key, "create", cmd.model_dump(), lambda: publish(a, cmd))


@router.post("/questions/{itemId}/revisions", status_code=201)
async def revise_question(a: Teacher, itemId: UUID, cmd: Question, key: WriteKey) -> Revision:
    """Create a full replacement against the latest local itemId, preserving previous assignments."""

    async def work():
        return await publish(a, cmd, prior=await fetch_source(a, itemId))

    return await write(a, key, "revise/" + str(itemId), cmd.model_dump(), work)


@router.post("/questions/{itemId}/duplicate", status_code=201)
async def duplicate_question(a: Teacher, itemId: UUID, key: WriteKey) -> Revision:
    """Copy a published school revision into a new editable question, retaining family and source rights."""

    async def work():
        row = await fetch_source(a, itemId)
        item_id = await a.db.fetchval(
            """INSERT INTO assessment_item
             (school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,published,
              presentation,question_id,question_version,author_id,authoring,copied_from,passage_id)
             SELECT school_id,family_id,subject,grade,item_type,stem,config,rubric,rights,true,
              $3,gen_random_uuid(),1,$4,coalesce(authoring,'null'::jsonb),id,passage_id
             FROM assessment_item WHERE school_id=$1 AND id=$2 RETURNING id""",
            a.school,
            itemId,
            row["display"],
            a.person,
        )
        await a.db.execute(
            """INSERT INTO competency_def_association
             (school_id,item_id,release,standard_id,primary_alignment,source_label,review_status)
             SELECT school_id,$2,release,standard_id,primary_alignment,source_label,review_status
             FROM competency_def_association WHERE item_id=$1""",
            itemId,
            item_id,
        )
        await a.db.execute(
            """INSERT INTO item_learning_component
             SELECT school_id,$2,release,component_id FROM item_learning_component WHERE item_id=$1""",
            itemId,
            item_id,
        )
        a.resource = item_id
        return await receipt(a, item_id)

    return await write(a, key, "duplicate", itemId, work)


async def check_items(a, items):
    if items and len(
        await a.db.fetch(
            "SELECT i.id" + VISIBLE + " AND i.id=ANY($2::uuid[]) FOR SHARE OF i,k", a.school, items
        )
    ) != len(items):
        raise missing()


COLLECTION = """SELECT f.id,f.title,f.version,f.author_id AS "authorId",
    ARRAY(SELECT t.item_id FROM collection_item t
       WHERE t.collection_id=f.id ORDER BY t.item_id) AS "itemIds"
    FROM question_collection f WHERE f.school_id=$1"""


@router.get("/collections")
async def collections(
    a: Teacher, cursor: UUID | None = None, limit: Limit = 50
) -> Page[Collection]:
    """School-visible collections of questions from any installed source."""
    rows = await a.db.fetch(
        COLLECTION
        + """ AND ($2::uuid IS NULL OR f.id>$2)
      ORDER BY f.id LIMIT $3""",
        a.school,
        cursor,
        limit + 1,
    )
    return page(rows, limit)


@router.get("/collections/{collectionId}")
async def get_collection(a: Teacher, collectionId: UUID) -> Collection:
    """Fetch an exact revision list. Use collectionId when searching /items."""
    a.resource = collectionId
    row = await a.db.fetchrow(COLLECTION + " AND f.id=$2", a.school, collectionId)
    if not row:
        raise missing()
    return Collection.model_validate(row)


async def save_collection(a, cmd, collection_id=None):
    await check_items(a, cmd.itemIds)
    if collection_id:
        old = await get_collection(a, collection_id)
        if old.authorId != a.person:
            raise HTTPException(403, "Only the collection author can edit it.")
        changed = await a.db.fetchval(
            """UPDATE question_collection SET title=$4,version=version+1
             WHERE school_id=$1 AND id=$2 AND version=$3 RETURNING id""",
            a.school,
            collection_id,
            cmd.version,
            cmd.title,
        )
        if not changed:
            raise HTTPException(409, "Refresh this collection before updating.")
        await a.db.execute("DELETE FROM collection_item WHERE collection_id=$1", collection_id)
    else:
        collection_id = await a.db.fetchval(
            """INSERT INTO question_collection(school_id,author_id,title)
            VALUES($1,$2,$3) RETURNING id""",
            a.school,
            a.person,
            cmd.title,
        )
    await a.db.executemany(
        """INSERT INTO collection_item (school_id,collection_id,item_id)
                            VALUES ($1,$2,$3)""",
        [(a.school, collection_id, item) for item in cmd.itemIds],
    )
    return await get_collection(a, collection_id)


@router.post("/collections", status_code=201)
async def create_collection(a: Teacher, cmd: Selection, key: WriteKey) -> Collection:
    """Collect up to 100 distinct installed or authored questions under a title."""
    return await write(a, key, "collection", cmd.model_dump(), lambda: save_collection(a, cmd))


@router.put("/collections/{collectionId}")
async def update_collection(
    a: Teacher, collectionId: UUID, cmd: CollectionUpdate, key: WriteKey
) -> Collection:
    """Replace a collection's title and question selection at the expected version."""
    return await write(
        a,
        key,
        "collection/" + str(collectionId),
        cmd.model_dump(),
        lambda: save_collection(a, cmd, collectionId),
    )


QUIZ_FIELDS = """id AS "quizRevisionId",quiz_id AS "quizId",title,
       author_id AS "authorId",version,item_ids AS "itemIds" """


@router.get("/quizzes")
async def quizzes(a: Teacher, cursor: UUID | None = None, limit: Limit = 50) -> Page[Quiz]:
    """List reusable school quizzes at their latest revisions."""
    rows = await a.db.fetch(
        "SELECT DISTINCT ON (quiz_id) "
        + QUIZ_FIELDS
        + """FROM quiz_revision WHERE school_id=$1 AND ($2::uuid IS NULL OR quiz_id>$2)
           ORDER BY quiz_id,version DESC LIMIT $3""",
        a.school,
        cursor,
        limit + 1,
    )
    return page(rows, limit, key="quizId")


@router.get("/quizzes/{quizId}")
async def get_quiz(
    a: Teacher, quizId: UUID, version: Annotated[int | None, Query(ge=1)] = None
) -> Quiz:
    """Return the current selection or an explicit historical version. Assign with quizRevisionId."""
    a.resource = quizId
    row = await a.db.fetchrow(
        "SELECT "
        + QUIZ_FIELDS
        + """FROM quiz_revision
       WHERE school_id=$1 AND quiz_id=$2 AND ($3::int IS NULL OR version=$3)
       ORDER BY version DESC LIMIT 1""",
        a.school,
        quizId,
        version,
    )
    if not row:
        raise missing()
    return Quiz.model_validate(row)


async def save_quiz(a, cmd, quiz_id=None):
    if quiz_id:
        old = await get_quiz(a, quiz_id)
        if old.authorId != a.person:
            raise HTTPException(403, "Use create_quiz for a separate copy.")
        if old.version != cmd.version:
            raise HTTPException(409, "A newer quiz revision exists.")
        version = old.version + 1
    else:
        version = 1
        quiz_id = uuid4()
    await check_items(a, cmd.itemIds)
    row = await a.db.fetchrow(
        """INSERT INTO quiz_revision(school_id,quiz_id,author_id,title,version,item_ids)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (school_id,quiz_id,version) DO NOTHING RETURNING """
        + QUIZ_FIELDS,
        a.school,
        quiz_id,
        a.person,
        cmd.title,
        version,
        cmd.itemIds,
    )
    if not row:
        raise HTTPException(409, "A newer quiz revision exists.")
    a.resource = row["quizRevisionId"]
    return Quiz.model_validate(row)


@router.post("/quizzes", status_code=201)
async def create_quiz(a: Teacher, cmd: QuizSource, key: WriteKey) -> Quiz:
    """Create or copy a reusable quiz. Publish an ordered list of mixed-source question revisions."""
    return await write(a, key, "quiz", cmd.model_dump(), lambda: save_quiz(a, cmd))


@router.post("/quizzes/{quizId}/revisions", status_code=201)
async def revise_quiz(a: Teacher, quizId: UUID, cmd: QuizEdit, key: WriteKey) -> Quiz:
    """Publish a replacement quiz at the given version. Existing assignments keep their revision."""
    return await write(
        a, key, "quiz/" + str(quizId), cmd.model_dump(), lambda: save_quiz(a, cmd, quizId)
    )


class QTI(Strict):
    """One QTI 3 XML item, with native metadata and no external files."""

    xml: str = Field(min_length=1, max_length=256000)
    subject: Title
    grade: Title = "Unspecified"
    rights: Title
    release: Title | None = None
    standardIds: Refs = Field(default_factory=list)
    componentIds: Refs = Field(default_factory=list)
    sourceLabels: list[Title] = Field(default_factory=list, max_length=32)
    sourceReference: Title | None = None


@router.get("/questions/{itemId}/qti", response_model_exclude_none=True)
async def export_question_qti(a: Teacher, itemId: UUID) -> QTI:
    """Return QTI 3 XML with the key and metadata for supported plain-text questions."""
    a.resource = itemId
    data = (await fetch_source(a, itemId))["authoring"]
    if not data:
        raise HTTPException(422, "This source is available only in the installed bank.")
    try:
        xml = write_qti(itemId, data)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return QTI(xml=xml, **{k: data[k] for k in QTI.model_fields if k in data})


@router.post("/questions/import-qti", status_code=201)
async def import_question_qti(a: Teacher, cmd: QTI, key: WriteKey) -> Revision:
    """Publish one QTI 3 item using the supported match_correct profile, with metadata."""
    try:
        fields = read_qti(cmd.xml)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    try:
        question = Question(**cmd.model_dump(exclude={"xml"}), **fields)
    except ValueError as exc:
        raise HTTPException(422, "Invalid scoring or content for this QTI interaction.") from exc
    return await write(a, key, "qti", cmd.model_dump(), lambda: publish(a, question))


class JSONCollection(Strict):
    """Portable school content with rights, scoring keys, widgets and optional graph tags."""

    title: Title
    questions: list[Question] = Field(max_length=100)


class ImportedCollection(Collection):
    warnings: list[str] = Field(default_factory=list)


@router.post("/collections/import", status_code=201)
async def import_collection(a: Teacher, cmd: JSONCollection, key: WriteKey) -> ImportedCollection:
    """Publish up to 100 JSON questions in a new collection atomically. Use only authorized content."""

    async def work():
        revisions = [await publish(a, q) for q in cmd.questions]
        collection = await save_collection(
            a, Selection(title=cmd.title, itemIds=[r.itemId for r in revisions])
        )
        return ImportedCollection(
            **collection.model_dump(),
            warnings=[
                f"Question {index}. {warning}"
                for index, revision in enumerate(revisions, 1)
                for warning in revision.warnings
            ],
        )

    return await write(a, key, "json-import", cmd.model_dump(), work)


@router.get("/collections/{collectionId}/export", response_model_exclude_none=True)
async def export_collection(a: Teacher, collectionId: UUID) -> JSONCollection:
    """Export a native school collection including keys. Installed catalog content is excluded."""
    folder = await get_collection(a, collectionId)
    rows = await a.db.fetch(
        "SELECT i.authoring" + VISIBLE + " AND i.id=ANY($2::uuid[]) ORDER BY i.id",
        a.school,
        folder.itemIds,
    )
    if len(rows) != len(folder.itemIds) or any(not r["authoring"] for r in rows):
        raise HTTPException(
            422, "Only collections consisting entirely of native questions can be exported."
        )
    return JSONCollection(title=folder.title, questions=[r["authoring"] for r in rows])
