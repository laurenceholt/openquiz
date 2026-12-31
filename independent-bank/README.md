# Independent question bank

This package runs against its own PostgreSQL database. It has four tables for frameworks, standards, question revisions and their alignments. No school identities, learner work or original state assessment files belong there. The school app continues to run with no bank configured.

## Connect a school

1. Apply [schema.sql](schema.sql) once in an empty, dedicated PostgreSQL database. On a managed service use a private database migration. Keep the database owner credential with the operator.
2. Load a licensed variant pack using the importer below. The code license covers the software. Each content provider retains its own rights and review policy.
3. Set the school's server-only `OQ_BANK_DATABASE_URL` to a read-only connection with SELECT on the four bank tables. Keep student and browser code away from this credential. The school offers every question the bank marks as published.
4. Restart the service. Its teacher and agent OpenAPI documents now include the external question routes. An approved teacher agent needs an active class and an ordinary staff grant. No bank password is given to the agent.

The publishing filter applies to new external searches, previews and selections. A quiz already created uses the selected school revisions. Removing a source or retiring a bank revision does not alter assignments already in a school.

## Try a quiz with an agent

Use the same school origin and teacher authorization as for [other agent operations](../docs/agents.md). These paths are relative to `/api/v1`.

1. Call `GET /external-bank/items?state=TX&grade=5&limit=10`. Optional filters are `state`, `grade` (including course names), `type` and `standard`. The standard matches a source label, normalized code or identifier. For another page supply the returned `nextCursor` as `cursor`. The maximum limit is 100.
2. Inspect the returned `familyId` and labels. Choose different families to avoid showing parallel variants in the same quiz. Use `GET /external-bank/items/{itemId}` for each full preview. Search and preview omit scoring keys.
3. Call `POST /quizzes` with a new `Idempotency-Key`, a title and an ordered `itemIds` array. The array can mix school items and external IDs. The school checks permissions and saves just those immutable revisions, scoring data and attributions in the quiz transaction.
4. Call `POST /classes/{classId}/assignments` with another key, a title, `quizRevisionId` from the receipt and either `learnerIds` or `wholeClass: true`. Students receive assigned presentations and controls from the school. Scoring uses the school snapshot.

## Load a pack

Use Node 22.13 or later. From this directory, install the locked dependencies with `npm ci`. Run `npm run import -- /private/operator-url /private/variants.json.gz` using paths to two private files. The first contains a PostgreSQL URL with write permission for the dedicated bank. The second contains gzip-compressed JSON.

The top-level object has four arrays named `competency_framework`, `competency_definition`, `catalog_item` and `catalog_alignment`. Use the field names in [the schema](schema.sql), omit the database-controlled `published` field, and include every framework referenced by a definition. Each question has one primary alignment. For an unverified label, mark its kind as `unresolved` and preserve the original label. [synthetic.ts](synthetic.ts) demonstrates the format with invented questions.

The importer checks the response contract, scoring key shape, presentation vocabulary and alignments before committing. Re-importing an identical pack is safe. Supply a fresh UUID and variant identifier for a revised question. Retire old versions by marking them unpublished in the bank. The importer does not infer content rights, verify mathematics or approve a question on a reviewer's behalf.

## Verify locally

Use the PostgreSQL 17 or 18 command-line tools with `initdb` and `pg_ctl` on PATH. Install dependencies in this directory and in `../school-ts`. Run these commands from here.

```zsh
npm run check
npm test
npm run integration
```

The integration exercise creates two databases on a temporary Unix socket. It uses the actual TypeScript request handler with an invented teacher agent and student. It tests admission controls, repeat imports, revision protection, quiz creation and assignment, school isolation and student scoring. No deployment or hosted account is needed.
