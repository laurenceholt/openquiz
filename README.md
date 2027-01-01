# Open Quiz

Open Quiz is an open-source classroom practice and assessment platform. Students answer questions in a browser. Teachers can follow a class in a live grid, review individual answers and assign practice. Student scoring and feedback run without AI.

Schools can also connect agents through the API. An administrator's agent can import a roster and assign teachers to classes. With a teacher's approval, an agent can create a quiz, assign it, look at the results and set follow-up practice within that teacher's classes.

## Try a classroom on your computer

With Node.js 24 and Python 3 installed, run these commands in a terminal.

```zsh
git clone https://github.com/laurenceholt/openquiz.git
cd openquiz
node demo/build.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Open [the classroom](http://127.0.0.1:8080/). Start as a teacher, assign a quiz, switch to a student to answer it and return to the teacher view to see the results. Press Control-C in the terminal to stop the server.

This walkthrough stores progress in your browser and includes the example answer keys. Use fictional data only. For accounts, live classroom updates and agent access, run the school service.

## Run a school

- **On your computer or a school server** · Run `docker compose up -d` from this repository to start Open Quiz and PostgreSQL. [Set up the first administrator](docs/self-hosting.md#start-on-one-computer).
- **In your own cloud account** · Use the [same package on a VM with HTTPS](docs/self-hosting.md#serve-a-school-or-district), or run the [TypeScript service](school-ts/README.md) with your own PostgreSQL database or Netlify.
- **Commercial hosting** · Coming soon. No provider is available yet.

Your school controls its data and can connect an [independent question bank](independent-bank/README.md). Review the [school readiness checklist](docs/operations.md#before-real-student-data) before using real student information.

- [Sign-in and rosters](docs/school.md) · [Agent access](docs/agents.md) · [Activity and privacy](docs/activity-and-privacy.md) · [LMS launch](docs/lti.md)
- [Questions and quizzes](docs/authoring.md) · [Math tools](docs/math.md) · [Student player and teacher grid](docs/delivery.md) · [Optional Focus extension](guard/README.md)
- [Full API](docs/openapi.json) · [Teacher tools](docs/agent-openapi.json) · [Admin tools](docs/admin-agent-openapi.json) · [Database model](docs/model.md)

The original software and nine example questions use the [Zero-Clause BSD license](LICENSE). The Open Quiz name and logo are reserved. Third-party data and separate question banks have their own terms. See [credits and licenses](NOTICE.md) and [security reporting](SECURITY.md).

## Try the classroom with PostgreSQL

The same interface can call the actual school API with an isolated, disposable database. Keep this version on your own computer. The walkthrough only issues credentials for its sample accounts and never connects to a school database. The walkthrough runs locally without an external service.

1. On macOS or Linux, use a non-root account with Python 3.11–3.13, uv and PostgreSQL 17 server tools installed. Ensure that initdb, pg_ctl and postgres are on the command path.
2. From the folder that contains this README, run the following in zsh.

```zsh
uv sync --frozen
uv run --frozen python -m openquizme.tour
```

3. Open [the classroom](http://127.0.0.1:8765/) and try the roles above. To try the optional practice coach, open Math 6A as Maya Chen and choose **Eli Brooks**. Eli already has a missed unit-rate question.
4. Choose **Approve coach**, **Approve for 1 hour** and **Run ratio check**. The coach should assign two ratio questions to Eli. Repeating the run should find the existing assignment. **Revoke access** stops further calls. Reloading the local walkthrough loses the agent secret, so revoke and reconnect if you reload.
5. Press Control-C in the terminal when finished. The walkthrough stops its local database and discards the example records. Start it again for a fresh demonstration.

The local tour also loads an optional operator-supplied question pack at `private-bank/variants.json.gz` into the temporary school. Without it, the starter set may have no unused questions on a missed standard. The ratio check still works.

The [example coach](examples/tour/coach.js) uses an explicit decision rule for the selected learner and class. It demonstrates how a client reads evidence, follows a Learning Commons link and issues an assignment. A single error is a reason to check a skill. It does not establish that a student lacks that skill.

## Run the API independently

For local development, create a dedicated, empty PostgreSQL database. The following example assumes that your local PostgreSQL account can create databases and sign in over a local socket. The demo loader refuses to replace an existing organization or credentials file. Omit the demo command for a blank schema. The standalone server never exposes the walkthrough's session route.

```zsh
createdb openquizme_dev
export DATABASE_URL='postgresql:///openquizme_dev'
uv run --frozen python -m openquizme migrate
uv run --frozen python -m openquizme demo
uv run --frozen uvicorn openquizme.main:app --host 127.0.0.1 --port 8766 --no-access-log --no-proxy-headers
```

The demo writes a private local file named tokens.local containing the fake human accounts' 24-hour credentials. Keep this file out of source control. Pass each credential only to its own client. The teacher approves a separate credential for the agent. See [the workflow](docs/agents.md). The running service publishes the full contract at /api/v1/openapi.json and the classroom subset at /api/v1/agent-openapi.json. The admin subset lives at /api/v1/admin-agent-openapi.json. Sign-in and external login handshakes are public entry points. The school API checks current authority before returning protected records.

### Install a school question bank

The repository contains nine examples. Use a trusted pack you have permission to use. With the standalone server's DATABASE_URL configured, supply the school's `schoolId` from `GET /api/v1/me` as SCHOOL_ID, then run the following from the repository root.

```zsh
uv run --frozen python -m openquizme import-bank --school "$SCHOOL_ID" --file private-bank/variants.json.gz
```

The command validates controls, scoring and layout, then activates revisions only in the named school. Repeating it preserves school item IDs and previous work. For the record format see [the importer](openquizme/catalog.py) and [the small synthetic pack](tests/test_follow_up.py). A pending review status remains visible after import. The operator is responsible for content review before classroom use.

## Verify the release

For the TypeScript service, follow the [school checks](school-ts/README.md). Run the Python reference suite with the commands below. It starts a temporary cluster, migrates each isolated test schema twice and removes it when finished.

```zsh
uv run --extra agent --frozen pytest --temporary-postgres -q
uv run --extra agent --frozen python -m tests.restore_drill
uv run --frozen ruff check
uv run --frozen ruff format --check .
```

Alternatively use a dedicated database with schema creation privileges via OPENQUIZME_TEST_DATABASE_URL and omit --temporary-postgres. Without either option, the database checks are skipped. Regenerate both contracts after an API change with `uv run --frozen python -m openquizme contract`. The contract tests check for drift.

## Limits before a school pilot

Use fictional data while evaluating the software. The implementation includes local accounts, optional OpenID Connect, scoped LMS launches, roster imports, grade exports, audit and a local MCP connector. Validate these against the target school before connecting a live provider. Roster and grade exchanges are operator initiated. See the [hosting checklist](docs/operations.md#before-real-student-data) for access, retention, recovery and accessibility work. The public code license excludes separately supplied item banks and third-party data.
