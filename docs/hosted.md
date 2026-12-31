# Hosted example school

This optional example runs the classroom demo and its example coach in a Netlify function backed by PostgreSQL. For a full school installation with the student player, staff tools and agent API, see the [TypeScript school service](../school-ts/README.md).

## Practice and assessment

The hosted adapter supports delivery windows, time limits, manual score release, draft saving, paste controls, tab-exit counts, stable shuffled order and the teacher response grid. Refresh the grid on demand. No timer polls Netlify. The fifth migration mirrors `migrations/007_delivery.sql`. Personal sign-in, staff agents, roster adapters, authoring, score adjustments and event streaming run in the [school edition](operations.md).

## Boundaries

- The browser starts a fresh fictional school on first use. An opaque HttpOnly cookie selects that school. The demo owner may choose a role within that school. Do not load real users or classroom data into this deployment.
- One-time student codes travel in a URL fragment or a manual form. The browser removes the fragment and posts the code to the same site. PostgreSQL atomically redeems the code and stores a digest of a separate device credential. A second claim fails. A phone can only present its bound student profile. Reconnecting the student replaces their prior phone session.
- The app reads current class membership on each operation, performs scoring on the server and stores the raw response and numeric result together. Submit once per action and reuse the same submission ID on network retries. Only first responses count for the UI score.
- Each new owner gets a new school. Reset and expiry end access. Records remain in the database until the operator applies a retention policy. No old browser storage is imported. The instance has no school login, verified identities or account recovery.
- The demo routes use same-origin browser requests, the X-OpenQuizMe header and a profile selector. The selector alone grants no access. The example coach uses a separately revocable bearer. External integrations should use the documented Python API.
- Netlify database compute, function execution and storage may incur usage charges. Requests occur on page load and user actions. No polling or push service is required.

## Hosted question catalog

Open the assignment picker in your demo. A teacher with an active class, or their approved agent, can call GET `/api/v1/catalog`. Optional filters include `state=NY`, `grade=6`, `standard=NY-6.RP.2` and `type=ShortAnswer`. A standard can be a source code, its normalized code or an ID. The index includes primary and secondary alignments. GET `/api/v1/catalog/{id}` returns student-facing layout and response configuration. The index omits diagrams and answer keys. Browser filtering and pagination run locally.

Submit the selected catalog IDs in `itemIds` on the existing class assignment endpoint. The server pins the revisions in that school during the assignment transaction. The returned assignment uses school-specific IDs for attempts and scores. GET `/api/v1/items?assignmentId={id}` retrieves those questions together. Student devices get assigned items only. The coach can review and assign [follow-up practice](agents.md#follow-up-practice) from the full catalog. Its separate ratio check uses the starter set. The demo accepts catalog IDs in the preview and pins them to school-specific IDs on assignment. The standalone API returns school-specific IDs throughout.

The optional server-side seed is a gzip JSON file at `private-bank/variants.json.gz` in the deployment root. It is deliberately excluded from Git and the public build. The function reads it when a teacher or coach first opens an empty catalog or requests follow-up practice. A transaction imports reference nodes, revisions and alignments together. See `hosted/catalog.mjs` for the record fields and `hosted/school.test.mjs` for a synthetic example. Presentation is a gzip-compressed, base64-encoded JSON tree of text, allowlisted HTML and MathML elements, and SVG image data. Scoring keys stay on the server. Once loaded, the catalog lives in PostgreSQL across deploys. Replacing the seed file alone will not modify published questions or assignments. With an empty database and no pack, the nine starter questions still work. The local walkthrough can read the same operator pack. Standalone installations activate it per school with [import-bank](../README.md#install-a-school-question-bank).

## Run the checks

Use the same PostgreSQL 17 and Python prerequisites as the local walkthrough. Install Node 22.13 or newer and run from the repository root.

```zsh
npm ci
uv sync --frozen
uv run --frozen python -m hosted.check
uv run --frozen pytest --temporary-postgres -q
npm run build
```

The Node checks use an isolated database on a temporary Unix socket. They exercise the migrations and simulate separate devices with independent cookies. Plain npm test skips the database exercise without the test launcher.

## Deploy

Use the Netlify project configuration in netlify.toml. Install dependencies and run npm run build. Publish dist with the function in netlify/functions and the committed migrations under netlify/database/migrations. Netlify provisions its database through the @netlify/database dependency. Keep credentials in the server runtime. Future schema changes go in new migrations. The first hosted migration mirrors migrations/001_core.sql and the second records its checksum and adds the shared example graph. The third adds the catalog and links it to school-owned questions.

For a separate static walkthrough, run node demo/build.mjs without the hosted flag. That output includes demonstration keys and stores progress locally. It is never the production build.
