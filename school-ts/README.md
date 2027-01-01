# Open Quiz school service

This is the TypeScript version of the full school API, student player and staff pages. The Node server and Netlify Function call the same request handler. The client uses ordinary HTML, CSS and JavaScript. The school needs PostgreSQL. The [independent question bank](../independent-bank/README.md) is optional.

For a packaged installation, follow the [Docker Compose guide](../docs/self-hosting.md). It includes PostgreSQL, a first-run setup page and maintenance commands. The steps below are for a standalone Node installation.

## Run a fictional school locally

Use Node 24, npm and a new PostgreSQL database. From the repository root, install the packages and build the browser assets.

```zsh
npm ci --prefix independent-bank
cd school-ts
npm ci
npm run check
npm run build
```

Set `DATABASE_URL` for this process using the operator's secret store. The setup commands use a database owner. Give the running service its own credentials. Use an empty database for a new installation. The installer keeps a checksum history and applies the shared SQL migrations once. The second command loads the example standards and Learning Components.

```zsh
npm run setup -- migrate
npm run setup -- graph
```

To create a school, set `OQ_BOOTSTRAP_FILE` to an owner-only JSON file outside the repository. Include `school` (school name), `schoolCode`, `username`, `name` (first administrator's display name) and `password` (15–256 characters). Use lowercase names without spaces for the school code and username. Run bootstrap only once per new school. Remove the file after saving the account in the operator's password manager.

```zsh
npm run setup -- bootstrap
unset OQ_BOOTSTRAP_FILE
npm start
```

Open [the local school](http://127.0.0.1:8766/). The service binds to loopback by default. Use `PORT` and `OQ_BIND` to change the listener behind a trusted HTTPS proxy. The [school guide](../docs/school.md) covers staff and student access. The [operations guide](../docs/operations.md) also describes the earlier Python installation, which remains available for regression checks.

## School browser sessions

Use HTTPS and set `OQ_PUBLIC_ORIGIN` to the exact school origin, including a nonstandard port if needed. Keep the school pages and API on that origin. Do not enable cross-origin credentialed requests or log cookies. For local testing, some browsers require HTTPS even on loopback. The end-to-end check uses OpenSSL to create a temporary certificate.

School pages use a host-only, Secure, HttpOnly, SameSite=Strict session cookie. The service checks the request origin on writes, rejects foreign Fetch Metadata and requires the school browser header on cookie requests. A tab sends its public credential ID to prevent a stale page from acting as the next user. Agents and standalone API clients continue using bearer credentials. The agent approval page uses a separate cookie scoped by the service to approval operations.

Refresh resumes the current account, quiz and saved draft. The server keeps the original expiry of two hours for students and eight for staff, or earlier if a card expires. On shared devices always choose **Sign out** and wait for the sign-in page before handing over the device. Closing one tab can leave the session active in the browser.

## Teach as an administrator

On **Class access** choose **Create class** and select **I teach this class**, or add yourself under **Manage teachers**. Choose **Teach** to work with those classes and **Administration** to return. Approve an agent from the appropriate view. The grant keeps only that role and checks current class memberships on each request.

Personal admin clients send `X-Open-Quiz-Role: teacher` on each teaching request, including grant creation. Omit it for administration. Agent requests cannot switch roles.

## Review activity or limit agent access

See [activity logs and ID-only agents](../docs/activity-and-privacy.md) for the two admin feeds, the operator setting and the limits of browser observations.

## Connect a teacher or administrator agent

### Connect in the browser

Set `OQ_PUBLIC_ORIGIN` on the school server to its exact HTTPS origin without a trailing slash. A local test may use an HTTP origin on 127.0.0.1. Leave the setting unset to disable hosted MCP. Serve `/mcp`, `/oauth/*` and the OAuth discovery routes on that origin. The Netlify function and local server both route them. Apply migrations through 019.

In **Agent access** copy the connector address into a Streamable HTTP MCP client. Use a client that supports dynamic registration for public clients and OAuth with S256 PKCE. The browser asks for your school login, the role to share and the duration. Approve only a connection you started and verify the return address. The server accepts loopback client callbacks and the stable ChatGPT HTTPS callback. Operators can set `OQ_MCP_REDIRECT_URIS` to additional trusted, exact HTTPS callback URLs separated by spaces. No wildcards. Each connection expires after the approved duration. Reconnect to renew, or revoke it immediately under **Agent access**.

The [MCP authorization specification](https://modelcontextprotocol.io/specification/latest/basic/authorization) describes discovery and resource binding. For this installation the resource is the full URL ending in `/mcp`. A two-minute single-use code binds the client, resource, callback and proof key. Access tokens for this endpoint cannot be used as API or local connector credentials. The hosted connector shares tool definitions, role checks, ID-only restrictions and audit records with the stdio connector.

For an optional real-client test after building the school, run `.venv/bin/python -m tests.getting_in --codex` from the repository root with the Codex app server on PATH and a Chromium headless shell installed. It uses a disposable school, isolated temporary Codex profile and a loopback callback. It exercises OAuth, reads and writes through tools, and tests revocation without a model call.

### Connect a local client

Approve a grant in the school. Follow the [grant storage instructions](../docs/agents.md) and configure an MCP client to launch the following command from this directory. Set the origin to the same school that issued the grant.

```zsh
node --import tsx src/agent.ts --origin http://127.0.0.1:8766 \
  --grant-file "$HOME/.config/open-quiz/school.json"
```

For direct HTTP clients, discover the installed tools at `/api/v1/agent-openapi.json` or `/api/v1/admin-agent-openapi.json`. To enable independent bank search, provide a read-only `OQ_BANK_DATABASE_URL` server-side. This adds the optional bank routes to the school and teacher contracts. The school offers every question the bank marks as published. Each selected revision is copied into the school when creating the quiz. Existing quizzes do not depend on a live connection to the bank.

## Deploy to Netlify

From the repository root, prepare a separate, private deployment directory. Keep the school and the older role-switching demo in separate projects.

```zsh
umask 077
node school-ts/stage.mjs "$HOME/.local/share/open-quiz-school"
cd "$HOME/.local/share/open-quiz-school"
npm ci
```

Link this directory to a dedicated Netlify project with a Netlify Database. The staged configuration publishes only `school-ts/public`, uses the Node matcher for `/api/v1/*` and packages the school migrations as an initial Netlify migration. Review the migration before the first deploy. Netlify owns that migration history. Do not run the standalone migrator against it. For further changes keep applied migrations immutable and add numbered migrations. The directory can also hold private installation files and must stay outside source control. Configure bank credentials in the function environment only. Deploy explicitly using the Netlify CLI. Never put grant files, credentials, bank archives or real rosters in the publish directory.

## Check the implementation

- Inside this directory, run `npm test`. Set `OPENQUIZME_TEST_DATABASE_URL` to a disposable PostgreSQL database to include the provider tests.
- From the repository root with the Python test environment and PostgreSQL tools installed, run `OQ_TYPESCRIPT=1 .venv/bin/python -m pytest --temporary-postgres`. HTTP and installed-agent fixtures target TypeScript. Python-specific unit tests continue to exercise the reference implementation. Unset the flag to run the original suite.
- After building the school assets, run `node tests/brand-smoke.mjs` from the root with the Playwright Chromium shell installed. The tests use synthetic records on local origins and block external requests.
- See the [deployment checklist](../docs/operations.md#before-real-student-data) and [optional Focus lab](../guard/README.md) before planning a pilot with students.

### Compare a staged school build with a published version

From a clean clone, run `node school-ts/stage.mjs "$SCHOOL_STAGE"` with a separate staging directory. In the staging directory run `npm ci`, then the build command in the staged `netlify.toml`. This is a local build. No deployment or database access is needed.

To check the result, set `SITE_ID` to the Netlify project ID. From the repository root, use the signed-in Netlify CLI to save the published file list once, outside Git. The comparison runs offline and can reuse the same list.

```zsh
umask 077
manifest="$(mktemp)"
netlify api listSiteFiles --data "{\"site_id\":\"$SITE_ID\",\"per_page\":500}" > "$manifest"
node tests/staged-files.mjs "$SCHOOL_STAGE/school-ts/public" "$manifest"
```

The check compares paths, byte counts and content hashes, including font notices and trailing whitespace. Netlify consumes `_headers` and `_redirects` as configuration. These, Netlify's internal metadata and server functions are outside the public file comparison.

## Teacher requests, returns and math entry

Teachers can use **Ask agent** on a class or student page to build an ID-only request. The school can separately require IDs on delegated API calls. See [activity and privacy](../docs/activity-and-privacy.md) for the school setting, the limits of browser observations, and the teacher's `return_activity` tool.

The school player loads [MathLive](https://github.com/arnog/mathlive) for short answers. The build copies the pinned module, KaTeX fonts and license notices locally. No third-party script, grading service or font network request is required. The keypad uses the question's configured number forms, algebra mode and variables. **Type instead** switches to the ordinary text field. The existing server scorer still determines validity and correctness. Visit `/math-entry` for a signed-out, ungraded preview.

Run `node school-ts/build.mjs` and `node tests/brand-smoke.mjs` from the repository root with the Playwright headless shell installed. The tests use synthetic accounts and intercept browser requests locally. When upgrading MathLive, recheck the layout hook for generated styles under the school's strict content security policy, entry conversion, selection, paste restrictions, keyboard focus and saved answers.

## Invite the first teacher of a school

Only the service operator approves a new school. Configure the installer and school server with the same `OQ_PUBLIC_ORIGIN` (HTTPS origin without a trailing slash), `OQ_MAIL_FROM`, `OQ_SMTP_HOST` and `OQ_SMTP_PORT` (587 with STARTTLS or 465 with TLS). Supply `OQ_SMTP_USER` and `OQ_SMTP_PASSWORD` through a secret store if the mail server requires authentication. Plain SMTP and HTTP are limited to loopback for tests.

Using the operator's installation environment in `school-ts`, set `OQ_INVITE_EMAIL` to one approved address and run `npm run setup -- invite`. The single-use email link verifies possession of the mailbox, expires in seven days and replaces any outstanding link for that address. No public registration or agent invitation route exists for new schools.

The teacher follows the link, chooses a school code and username, creates the first class and pastes one name per line under **Add students**. Each line creates a new record. Choose **Teach** for cards and assignments. Use the school's questions or have an approved teacher agent create questions. New schools start empty.

**Forgot password?** emails a single-use link valid for 30 minutes to the verified address. Completing a reset signs out existing sessions and revokes delegated access. Staff without a verified mailbox use administrator reissue. The API returns the same message for unknown accounts.

After building the school, run `.venv/bin/python -m tests.getting_in` at the repository root. It creates a disposable database, loopback SMTP inbox and temporary Chromium session, including a print-to-PDF check. It sends no external mail.

## Give staff their first login

Under **Class access**, choose **Import teachers** and paste new names, one per line. Invite one person or use **Invite all without a login**. An admin agent can call `request_invitations` to queue that same batch. A person must open it before any codes are generated. Print and distribute the slips privately, then choose **Hide invitations**. Reissuing an existing login requires confirmation and revokes existing sessions. Staff enter the one-use code under **Activate a staff account** within seven days.
