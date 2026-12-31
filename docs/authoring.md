# Questions, quizzes and standard IDs

The TypeScript school service shares its API contract with the [Python reference](../openquizme/main.py). Paths are relative to `/api/v1`. A teacher with an active class or their approved agent can read and publish school content. Students receive only the assignment presentation and response controls. Treat question definitions, exports and scoring keys as teacher-only data.

For writes on this page, include an `Idempotency-Key` header of up to 128 letters, digits, periods, underscores, colons or hyphens. A retry with the same credential, key and payload returns the saved receipt. Reusing the key for a different operation or payload returns 409. Preview needs no key and saves nothing.

## Create a question

Read the author-only `warnings` on previews, saved revisions and collection imports. Equation mode accepts any equation with the same solutions, including a copy of the prompt. For “Solve 2x + 4 = 14”, choose a number answer with key `5`. Reserve equation mode for tasks that ask for an equivalent equation.

1. Search `GET /standards` for an exact code and release, then `GET /components?standardId=e517ebad-b8d2-5567-a116-93d160d583fd` for directly linked Learning Components. The example uses the bundled graph.
2. Send this JSON to `POST /questions/preview`. Check the rendered layout and assess whether the key is correct. The service validates compatibility with the scorer, not the intended mathematics.
3. Send the same body to `POST /questions`. Keep the returned `itemId` for assignment or revision.

```json
{
  "subject": "Mathematics",
  "grade": "6",
  "stem": "A cyclist rides 6 miles in 2 hours. Which statement describes the cyclist’s average speed?",
  "itemType": "MultipleChoice",
  "config": {
    "min": 1,
    "max": 1,
    "options": {
      "a": "2 miles per hour",
      "b": "3 miles per hour",
      "c": "6 miles per hour"
    },
    "order": ["a", "b", "c"]
  },
  "rubric": ["b"],
  "release": "v1.18.0",
  "standardIds": ["e517ebad-b8d2-5567-a116-93d160d583fd"],
  "componentIds": ["523d04e7-47d8-55c7-bc44-792f3e01bfda"],
  "rights": "School authored"
}
```

Each revision has one interaction. `MultipleChoice` and `MultipleResponse` use a list of distinct choice IDs. `Matching` maps each target to one option ID. `ShortAnswer` uses a numeric or algebraic string, or a list of accepted words or phrases. Provide explicit order when it matters. The server freezes the supplied order or initial object insertion order. See [math and widget examples](math.md) for LaTeX, tables, diagrams and deterministic scoring.

### Optional working with an automatically scored answer

To enable steps for selected questions in just one assignment, use [the assignment setting](delivery.md#show-your-work). To opt in at authoring time instead, set `config.allowWorking` to `true` on a question revision. This adds **Show your work (optional)** to the student player. A student can type steps or skip the box. The usual answer key scores the final answer alone. Scoring, attempts, release settings and the class average work as they do for the same question without steps. A written response with a teacher rubric is still a separate interaction.

For example, send this question to `POST /questions` and assign the returned item ID.

```json
{
  "subject": "Mathematics",
  "grade": "5",
  "itemType": "ShortAnswer",
  "stem": "What is three fourths of 32?",
  "config": { "forms": ["integer"], "unit": "", "allowWorking": true },
  "rubric": "24"
}
```

The same option works with algebra, typed words, single choice, multiple selections and matching. It defaults to off. Use the native JSON format to preserve the option across schools. Student work belongs to the school response and is never part of the question.

### Typed words

```json
{
  "subject": "English",
  "grade": "5",
  "stem": "Name the capital of France.",
  "itemType": "ShortAnswer",
  "config": { "input": "text", "exactAccents": true },
  "rubric": ["Paris", "City of Paris"]
}
```

Keep accepted answers in the private rubric. Provide 1–100 nonempty alternatives of up to 256 characters each. Students submit one string. Matching ignores capitalization, differences in whitespace and curly versus straight quotation marks. Accents matter unless the author sets `exactAccents` to false. The response grid retains the student's original spelling and punctuation. Use native JSON for this interaction.

### Alignments

- Omit `standardIds`, `componentIds` and `release` together for an unaligned question. `sourceLabels` preserves unverified publisher labels and `sourceReference` can hold an upstream ID. Neither creates an alignment. A local **Unaligned** marker satisfies older bank fields and is excluded from standard searches and progress.
- The only supported subskills are [Learning Commons Learning Components](https://docs.learningcommons.org/knowledge-graph/datasets/learning-components/schema). Use IDs from the same installed release and subject. One component can support several standards. The API saves all matching installed direct supports links as question alignments, with the first explicit standard as primary. For component-only input, a Multi-State standard comes first when available, then code and ID. If both lists are supplied, a selected component must support the primary standard.
- In the example, the educator chooses New York as primary. Common Core is also searchable through the component. Standard progress uses the primary alignment. `GET /classes/{classId}/components/progress` counts first answers for explicitly tagged components. Do not infer component mastery from a single response, or tag every subskill of a standard just because a question tests that standard.
- The [starter projection](../examples/components.json) has 14 components and 17 supports links. To install a trusted supplemental projection, an operator runs `python -m openquizme.components --file private-bank/components.json` against the configured PostgreSQL service after installing the matching standards. Only links to installed standards in the same release are loaded. The optional bank and its supplement are independent of the software. See [attribution](../NOTICE.md).

## Edit, collect and assign

- `GET /items` searches the school bank and installed sources. Filter by `componentId`, `standardId`, `collectionId`, subject, grade, state or response type. The default is the latest authored revision. Use `includePrior=true` for history. A collection retains its exact selection.
- `GET /items/{itemId}` returns the presentation, scoring key and standard labels. `GET /questions/{itemId}` returns native authoring source and a revision receipt. `POST /questions/{itemId}/duplicate` creates an independent school copy in the same family, with rights and source retained. Legacy copies without a native definition preserve the original presentation and require a full replacement to edit.
- `POST /questions/{itemId}/revisions` accepts the complete replacement against the most recent revision. Only the author can revise. The response has a new `itemId` and the same `questionId` and `familyId`. Concurrent stale edits return 409. A revised widget design can be applied by republishing the saved source as a new revision.
- `POST /collections` creates a school folder with a title and up to 100 distinct item IDs. Read or replace it with `GET` or `PUT /collections/{collectionId}`. Include the current version to replace it. Collections are unordered.
- `POST /quizzes` takes a title and an ordered list of 1–100 distinct item IDs drawn from any available sources. `GET /quizzes/{quizId}` accepts an optional version. `POST /quizzes/{quizId}/revisions` requires the current version plus the complete new selection and title. Only the author may revise. Copy a quiz by posting its title and selection as a new quiz.
- Send the immutable `quizRevisionId` with the assignment title and recipient selection to `POST /classes/{classId}/assignments`. Existing assignments keep the original order, question revisions, keys and presentations. A later edit never changes previous work.

## Exchange content

**Native JSON** carries the full source. `POST /collections/import` accepts a title and a `questions` list of up to 100 definitions in the format above. All questions are validated and published in a new folder in one transaction. `GET /collections/{collectionId}/export` returns the same shape, including rights, scoring keys, widgets and graph tags. A folder containing installed content without native authoring source is rejected as a whole. Alignments on the destination require the same installed graph release and supports links. Only import and share content for which you have rights.

**QTI 3 XML** is available through `GET /questions/{itemId}/qti` and `POST /questions/import-qti`. The envelope is JSON. Its `xml` string holds one standalone assessment item. Subject and rights are required, with optional grade, alignments and source metadata alongside it. The XML contains the answer key. The importer creates fresh native IDs. Keep publisher item IDs in `sourceReference` if needed.

The [QTI 3 profile](https://www.imsglobal.org/spec/qti/v3p0/guide/) supports plain-text single and multiple choice, one answer per matching row with optional reuse, and unitless integer entry. It expects one RESPONSE declaration, one numeric SCORE outcome and the match_correct template. Imported answers must be nonempty and all matching rows must be completed. Use this profile for complete responses scored correct or incorrect. Generated examples of each interaction were checked against the [QTI 3.0.1 XML Schema](https://purl.imsglobal.org/spec/qti/v3p0/schema/xsd/imsqti_asiv3p0p1_v1p0.xsd).

This is a limited adapter. Unsupported structures return 422, including rich markup, figures, math notation, multipart items, shuffled interactions, partial credit and custom scoring. XML is limited to 256,000 characters. DTDs, comments, external files, custom entities and content archives are unsupported. Native JSON is the appropriate format for questions using widgets or algebra.

## Exchange school standard identifiers

The [CASE 1.1](https://www.imsglobal.org/spec/case/v1p1/impl/) adapter reads a projection of one CFPackage. A school administrator or approved admin agent sends `POST /standards/case/import` with the package and an explicit mapping list. Each mapping points to an **existing standard** in the given release. A school can preserve the publisher's own identifiers even when its code differs from Learning Commons.

```json
{
  "release": "v1.18.0",
  "package": {
    "CFDocument": {
      "identifier": "district-2026",
      "title": "District mathematics",
      "uri": "urn:example:math"
    },
    "CFItems": [
      {
        "identifier": "M-01",
        "uri": "urn:example:math:01",
        "CFItemType": "Standard",
        "humanCodingScheme": "6.RATE"
      }
    ],
    "CFAssociations": []
  },
  "mappings": [
    {
      "itemIdentifier": "M-01",
      "standardId": "e517ebad-b8d2-5567-a116-93d160d583fd"
    }
  ]
}
```

The example shows only consumed fields. Providers may include other CASE metadata. The service stores selected standard IDs and URIs, document title, display code and any referenced exactMatchOf identifier. It never fetches the URIs. Only CFItems explicitly typed Standard or Learning Standard can be selected. If a mapping cites an `associationIdentifier`, that relationship must be an exactMatchOf between the stated IDs. Codes, proximity and text alone never create links. The adapter does not create graph nodes or ingest arbitrary taxonomies.

Teachers with an active class, admins and their delegates call `GET /standards/case/crosswalk`. Filter by `release` and `standardId` to label progress records, or by `documentIdentifier` and `itemIdentifier` to find an internal ID for an assignment search. Use the returned version on a replacement mapping to correct a school link. A conflict fails the whole request. The current lookup does not alter or re-score existing evidence. Each package can contain up to 10,000 items, 30,000 associations and 200 selected pairs per call.

## Written work in the TypeScript school edition

Use native JSON for a teacher-marked paragraph. Give the author’s maximum points and a private rubric. The example allows up to four points.

```json
{
  "subject": "English",
  "grade": "5",
  "itemType": "WrittenResponse",
  "stem": "Explain why the character turned back. Use evidence from the story.",
  "config": {"maxPoints": 4},
  "rubric": "Award two points for the explanation and one for each supporting detail, up to two details."
}
```

A learner can save a draft, then submit one written response of up to 8,192 characters. Only a signed-in teacher can award points. Neither scorer assigns an automatic mark. The Python reference service supplies the shared schema and supports automatic scoring, while the school service implements the [human marking and release workflow](delivery.md). The standalone QTI profile excludes this type.

## Attach one reading to several questions

1. Send `POST /passages` with `{"title":"Field notes","text":"We noticed three nests in the oak."}`. The body can contain up to 32,768 plain text characters, including paragraph breaks. Save the returned `id`.
2. Set `passageId` on each question sent to `POST /questions`. Use a new idempotency key for each write. Include the question IDs in the intended reading order in a quiz or assignment. With shuffling enabled, each passage and its questions move together, keeping their internal order.
3. Use `GET /passages/{passageId}` to read the text as a teacher. The teacher connector exposes `create_passage` and `get_passage` when free text is allowed. Students receive each assigned passage once in the practice response, keyed by ID. Short texts already embedded in a question can stay there.

Passage IDs belong to one school. To change the text, create a new passage and revise the questions that should use it. Existing assignments keep their original text. JSON collection exports retain the local IDs, so copy the texts and replace those IDs when moving a set between schools. Standalone QTI export refuses questions that depend on a shared reading.
