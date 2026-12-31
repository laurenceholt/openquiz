"""Public request and response contracts. Names and IDs are scoped to one installation."""

from typing import Annotated, Generic, Literal, TypeVar
from uuid import UUID

from asyncpg import Record
from fastapi import Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

ItemType = Literal[
    "MultipleChoice", "MultipleResponse", "ShortAnswer", "Matching", "WrittenResponse"
]
Title = Annotated[str, Field(min_length=1, max_length=180, pattern=r"^[^\x00]*[^\s\x00][^\x00]*$")]
Limit = Annotated[int, Query(ge=1, le=200)]
Entry = Annotated[str, Field(max_length=256, pattern=r"^[^\x00]*$")]
Answer = (
    Entry
    | Annotated[list[Entry], Field(max_length=100)]
    | Annotated[dict[Entry, Entry], Field(max_length=100)]
)
# Written work and the private teacher rubric may be longer than a short entry.
ResponseValue = Answer | Annotated[str, Field(max_length=8192, pattern=r"^[^\x00]*$")]
T = TypeVar("T")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def from_database(cls, value):
        return dict(value) if isinstance(value, Record) else value


class Page(Strict, Generic[T]):
    data: list[T]
    nextCursor: str | None


class ProgressPage(Page[T], Generic[T]):
    unalignedAnswers: int = Field(
        description="Submitted answers without a verified primary standard across the filtered report, before pagination."
    )


def page(rows, limit, key="id"):
    return {
        "data": [dict(x) for x in rows[:limit]],
        "nextCursor": str(rows[limit - 1][key]) if len(rows) > limit else None,
    }


class Error(Strict):
    detail: str


class Person(Strict):
    id: UUID
    displayName: str


class Class(Strict):
    learnerCount: int | None = None
    id: UUID
    title: str
    subject: str


class Identity(Strict):
    schoolId: UUID
    personId: UUID
    role: Literal["student", "teacher", "admin"]
    credentialId: UUID
    agentName: str | None
    expiresAt: AwareDatetime


class ApproveAgent(Strict):
    agentName: Title
    validHours: int = Field(default=168, ge=1, le=720)


class Connection(Strict):
    id: UUID
    agentName: str
    expiresAt: AwareDatetime


class NewConnection(Connection):
    token: str


class Standard(Strict):
    id: UUID
    release: str
    code: str
    jurisdiction: str
    subject: str
    statement: str
    attribution: str
    license: str


class Link(Strict):
    relation: Literal["hasStandardAlignment", "hasPrerequisite"]
    targetId: UUID
    code: str
    similarity: float | None


class StandardDetail(Standard):
    links: list[Link]


class ScoredConfig(Strict):
    allowWorking: bool = Field(
        default=False,
        description="Offer an optional space for steps. Only the final answer is scored.",
        exclude_if=lambda value: not value,
    )


class ChoiceConfig(ScoredConfig):
    min: int
    max: int
    options: dict[str, str]

    order: list[str] | None = None


class AlgebraConfig(ScoredConfig):
    input: Literal["algebra"]
    mode: Literal["expression", "equation"]
    variables: list[Annotated[str, Field(pattern=r"^[a-z]$")]] = Field(min_length=1, max_length=4)

    @model_validator(mode="after")
    def check_variables(self):
        if len(set(self.variables)) != len(self.variables) or (
            self.mode == "equation" and len(self.variables) != 1
        ):
            raise ValueError("Provide distinct variables and one variable per equation")
        return self


class WritingConfig(Strict):
    maxPoints: int = Field(
        ge=1, le=2147483647, description="Maximum points on the teacher's rubric"
    )


class TextConfig(ScoredConfig):
    """Score against an author-only list of accepted words or phrases in rubric."""

    input: Literal["text"]
    exactAccents: bool = True


class NumberConfig(ScoredConfig):
    input: Literal["number"] = "number"
    forms: list[Literal["integer", "decimal", "fraction", "mixed"]]
    unit: str


class MatchConfig(ScoredConfig):
    targets: dict[str, str]
    options: dict[str, str]
    reuse: bool
    capacityPerTarget: Literal[1]

    order: list[str] | None = None
    targetOrder: list[str] | None = None
    rowHeading: str | None = None


class Layout(Strict):
    """Display data for the included MathML and SVG renderer. No scoring data."""

    body: list[str | list] = Field(min_length=1)
    options: dict[str, list] | None = None
    targets: dict[str, list] | None = None


class Passage(Strict):
    """An immutable shared reading, displayed as plain text with line breaks."""

    title: Title
    text: Annotated[
        str, Field(min_length=1, max_length=32768, pattern=r"^[^\x00]*[^\s\x00][^\x00]*$")
    ]


class Delivery(Strict):
    passageId: UUID | None = None
    id: UUID
    itemType: ItemType
    stem: str
    config: ChoiceConfig | NumberConfig | MatchConfig | AlgebraConfig | TextConfig | WritingConfig
    layout: Layout | None = None
    subject: str | None = None


class Item(Delivery):
    familyId: UUID
    subject: str
    grade: str
    primaryStandardId: UUID
    release: str
    standardCode: str
    reviewStatus: str
    rights: str
    state: str | None = None
    variant: int | None = None
    standardCodes: list[str]


class Alignment(Strict):
    release: str
    standardId: UUID
    primary: bool
    sourceLabel: str
    standardCode: str
    kind: str
    reviewStatus: str


class BankItem(Item):
    rubric: ResponseValue
    alignments: list[Alignment]


class IndexEntry(Strict):
    id: UUID
    familyId: UUID
    state: str
    grade: str
    variant: int
    stem: str
    itemType: ItemType
    reviewStatus: str
    standardIds: list[UUID]
    labels: list[str]


class IndexStandard(Strict):
    id: UUID
    code: str
    release: str
    statement: str
    kind: str


class Catalog(Page[IndexEntry]):
    standards: list[IndexStandard]


class SuggestedItem(Delivery):
    familyId: UUID
    grade: str
    state: str | None
    variant: int | None
    sourceItemId: UUID
    sourceNumber: int
    sourceNumbers: list[int]
    standardId: UUID
    standardCode: str
    release: str
    reviewStatus: str
    reason: Literal["new_family", "parallel_variant"]


class FollowUp(Strict):
    sourceAssignmentId: UUID
    sourceTitle: str
    learnerId: UUID
    existingAssignmentId: UUID | None
    answeredCount: int
    itemCount: int
    missedCount: int
    status: Literal["ready", "incomplete", "all_correct", "no_match", "assigned", "cancelled"]
    items: list[SuggestedItem]


class Policy(Strict):
    mode: Literal["practice", "assessment"] = "practice"
    opensAt: AwareDatetime | None = None
    closesAt: AwareDatetime | None = None
    timeLimitMinutes: int | None = Field(default=None, ge=1, le=1440)
    maxAttempts: int | None = Field(
        default=None,
        ge=1,
        le=100,
        description="Maximum answers per question. Assessment allows one.",
    )
    scoreRelease: Literal["immediate", "complete", "manual"] | None = None
    answerRelease: Literal["question", "complete", "closed", "never"] | None = Field(
        default=None,
        description="Practice defaults to question (right or out of tries). Assessments default to closed (everyone closed or scores explicitly released). Complete waits for this student. Never withholds keys.",
    )
    blockPaste: bool = True
    shuffleItems: bool = False
    readAloud: bool = Field(
        default=True,
        description="Offer on-device Listen controls for the question and choices. Turn off for reading assessments.",
    )

    @model_validator(mode="after")
    def check_policy(self):
        if self.opensAt and self.closesAt and self.closesAt <= self.opensAt:
            raise ValueError("Opening must precede closing")
        if self.mode == "assessment" and self.answerRelease == "question":
            raise ValueError("Assessment answers cannot be released question by question")
        if self.mode == "assessment" and (
            self.maxAttempts not in (1, None) or self.scoreRelease == "immediate"
        ):
            raise ValueError("Assessment scores are withheld until completion or teacher release")
        return self


class Assign(Policy):
    workingItemIds: list[UUID] | None = Field(
        default=None,
        max_length=100,
        description=(
            "Offer optional unscored steps for exactly these automatically scored questions on "
            "this assignment. An empty list disables all boxes. Omitting this field uses each "
            "question's explicit allowWorking setting, which defaults to false."
        ),
    )
    autoEnroll: bool = Field(
        default=False,
        strict=True,
        description="Include later joiners on this whole-class assignment while it remains open.",
    )
    title: Title
    learnerIds: list[UUID] | None = Field(default=None, min_length=1, max_length=200)
    wholeClass: bool = Field(default=False, strict=True)
    followUpFor: UUID | None = Field(
        default=None,
        description="Source assignment ID. Send a subset of the current preview IDs for exactly one learner.",
    )
    itemIds: list[UUID] | None = Field(default=None, min_length=1, max_length=100)
    quizRevisionId: UUID | None = None
    dueAt: AwareDatetime | None = None

    @model_validator(mode="after")
    def recipients(self):
        if bool(self.itemIds) == bool(self.quizRevisionId):
            raise ValueError("Choose itemIds or quizRevisionId")
        if self.followUpFor and (self.wholeClass or len(self.learnerIds or []) != 1):
            raise ValueError("A follow-up has exactly one learner")
        if self.wholeClass == bool(self.learnerIds):
            raise ValueError("Supply either learnerIds or wholeClass=true")
        if self.autoEnroll and not self.wholeClass:
            raise ValueError("Automatic enrollment requires a whole-class assignment")
        for values in [self.learnerIds or [], self.itemIds or [], self.workingItemIds or []]:
            if len(values) != len(set(values)):
                raise ValueError("Duplicate IDs are not allowed")
        return self


class Edit(Strict):
    autoEnroll: bool | None = Field(default=None, strict=True)
    opensAt: AwareDatetime | None = None
    closesAt: AwareDatetime | None = None
    version: int = Field(ge=1)
    title: Title | None = None
    dueAt: AwareDatetime | None = None
    status: Literal["active", "cancelled"] | None = None

    @model_validator(mode="after")
    def validate_change(self):
        if not self.model_fields_set - {"version"} or any(
            getattr(self, x) is None
            for x in self.model_fields_set - {"dueAt", "opensAt", "closesAt"}
        ):
            raise ValueError("Specify a title, status or date. Only dates can be cleared.")
        return self


class Task(Policy):
    id: UUID
    classId: UUID
    title: str
    status: Literal["active", "cancelled"]
    version: int
    dueAt: AwareDatetime | None
    createdAt: AwareDatetime


class Assignment(Task):
    workingItemIds: list[UUID] = Field(
        default_factory=list, description="Assigned questions with optional unscored steps enabled."
    )
    endedLearnerIds: list[UUID] = Field(
        default_factory=list, description="Students who handed in or reached their deadline."
    )
    autoEnroll: bool = False
    wholeClass: bool = False
    writingPoints: dict[UUID, int] | None = None
    quizRevisionId: UUID | None = None
    scoresReleased: bool = False
    followUpFor: UUID | None
    learnerIds: list[UUID]
    itemIds: list[UUID]
    teacherId: UUID
    agentName: str | None


class PracticeTask(Task):
    finished: bool | None = Field(
        default=None, description="All answered, handed in, or past the student's deadline."
    )
    hasWork: bool | None = Field(
        default=None, description="The student started a timer, answered or handed in."
    )
    runNumber: int = Field(
        default=1,
        ge=1,
        description="Quiz run from practice detail. Increases only on a teacher restart.",
    )
    itemCount: int
    answeredCount: int
    correctCount: int | None
    pointsEarned: float | None = None
    pointsPossible: int | None = None
    waitingForTeacher: bool = False
    startedAt: AwareDatetime | None = None
    deadline: AwareDatetime | None = None
    serverNow: AwareDatetime | None = None
    paused: bool = False
    extraMinutes: int = 0


class WithWorking(Strict):
    working: str | None = Field(
        default=None,
        max_length=8192,
        pattern=r"^[^\x00]*$",
        description="Optional student steps, unscored. Only for items with allowWorking enabled.",
        exclude_if=lambda value: value is None,
    )


class OwnResponse(WithWorking):
    itemId: UUID
    answer: ResponseValue
    correct: bool | None
    points: float | None = None
    maxPoints: int | None = None
    submittedAt: AwareDatetime


class SavedDraft(WithWorking):
    itemId: UUID
    answer: ResponseValue
    version: int


class Solution(Strict):
    answer: ResponseValue | None = None
    explanation: str | None = None


class Practice(PracticeTask):
    solutions: dict[UUID, Solution] = Field(default_factory=dict)
    passages: dict[UUID, Passage] = Field(default_factory=dict)
    drafts: list[SavedDraft] = Field(default_factory=list)
    feedback: dict[UUID, str] = Field(default_factory=dict)
    responses: list[OwnResponse]
    items: list[Delivery]


class Submission(WithWorking):
    runNumber: int = Field(
        default=1,
        ge=1,
        description="Quiz run from practice detail. Increases only on a teacher restart.",
    )
    itemId: UUID
    submissionId: UUID
    answer: ResponseValue


class Score(Strict):
    solution: Solution | None = None
    id: UUID
    itemId: UUID
    assignmentId: UUID
    submissionId: UUID
    attemptNumber: int
    correct: bool | None
    points: float | None = None
    maxPoints: int | None = None
    submittedAt: AwareDatetime


class Attempt(Score, WithWorking):
    withdrawn: bool
    learnerId: UUID
    answer: ResponseValue
    standardId: UUID
    standardCode: str
    release: str
    familyId: UUID


class Progress(Strict):
    pointsEarned: float | None = None
    pointsPossible: int | None = None
    standardId: UUID
    standardCode: str
    release: str
    learnerCount: int
    distinctFamilies: int
    firstAttempts: int
    firstCorrect: int
    attempts: int
    correct: int
    lastAttemptAt: AwareDatetime


class LearnerProgress(Progress):
    withdrawn: bool
    learnerId: UUID


class Audit(Strict):
    id: int
    requestId: UUID
    occurredAt: AwareDatetime
    teacherId: UUID
    agentName: str | None
    credentialId: UUID
    action: str
    resourceId: UUID | None
    outcome: int
