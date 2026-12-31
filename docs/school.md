# School accounts, rosters and grade exchange

This guide describes the standalone Python service. The public walkthrough uses fictional accounts with its own session flow. Use a separate database for each environment.

## Start a local school

From the repository root with uv, Python 3.11–3.13 and a local PostgreSQL account, create a new development database in zsh. Choose your own school and login names. The installer applies migrations and asks for the administrator password twice in the terminal. Never send the password to an agent.

```zsh
createdb openquiz_school
export DATABASE_URL='postgresql:///openquiz_school'
uv run --frozen python -m openquizme.bootstrap \
  --school 'Maple Grove' --code maple \
  --name 'Lee Hill' --username lee
uv run --frozen uvicorn openquizme.web:app \
  --host 127.0.0.1 --port 8766 --no-access-log --no-proxy-headers
```

A successful installation prints a school UUID. Open [the school sign-in page](http://127.0.0.1:8766/), select **Staff**, enter `maple`, `lee` and the password chosen during installation, then select **Sign in**. Enrolled children use **Student PIN** or **Pictures** with a personal card. The school begins empty. The installer rejects a duplicate school code. The public API cannot create administrators.

Use `http://127.0.0.1:8766/api/v1` as the base for the paths below. For clients, see the [full contract](openapi.json), [administrator tools](admin-agent-openapi.json) and [teacher tools](agent-openapi.json).

## School browser sign-in

The [TypeScript school pages](../school-ts/README.md#school-browser-sessions) use an HttpOnly cookie and resume the existing session after a refresh. Choose **Sign out** before changing users. The bearer instructions below are for API clients.

## Staff accounts and delegation

1. Sign in with `POST /auth/login` using `schoolCode`, `username` and `password`. Codes and usernames are case insensitive. Use a unique passphrase of 15–256 characters. The response includes a bearer token and expiry. Staff sessions last eight hours.
2. Send `Authorization: Bearer <token>` to authenticated endpoints. Inspect `GET /me` to confirm the school, staff member and role.
3. A human administrator or teacher can give a client its own grant with `POST /me/agents` and a body such as `{"agentName":"Roster helper","validHours":8}`. The secret is returned once. The grant lives independently of the browser session, for up to 720 hours. Use `GET /me/agents` and `DELETE /me/agents/{agentId}` to inspect and revoke. Agents cannot authorize another agent, issue sign-in cards, reset passwords or bind identities.
4. To change a local password, `POST /auth/password` with the same fields as login and `newPassword`. This ends existing sessions and grants and returns a new session. `POST /auth/logout` ends the presented credential. Always clear it from the device.
5. For a teacher's first login or reset, a personal administrator calls `POST /admin/people/{personId}/activation` with `username`. Securely convey the single-use activation code to that teacher. It expires after seven days in the TypeScript school service and 24 hours in the Python reference. The teacher sends `activationCode` and `password` to `POST /auth/activate`. A reset invalidates old local credentials, sessions and grants. Independently linked school SSO can still sign in. Deactivate the person to end all access.

Administrator agents can manage teachers and classes throughout their school. Teacher agents have the teacher's current classroom rights and can read answers and write assignments. Choose trusted clients and short lifetimes. Any staff grant is sensitive even when it carries no direct student data.

## Student shortcuts

After issuing a sign-in card, choose **Copy student sign-in link**. The URL fragment contains a join code. Send the PIN or picture sequence separately. A teacher can also append \`&assignment=\` and the assignment UUID to the shortcut. The player removes the fragment before requesting sign-in. The server still verifies the secret, enrollment and assignment before delivering questions. Opening a link alone does not start the assignment or its timer.

## Build the directory

An administrator or authorized administration agent can perform these operations.

- `GET /admin/school` reads the school profile. `PATCH /admin/school` updates the name. Changing the sign-in code requires a personal administrator.
- `POST /admin/people` registers a teacher or learner. Send `displayName`, `role` (`teacher` or `student`) and a stable `externalId`. `POST /admin/classes` creates a section with `title`, `subject` and a unique `externalId` per term. Both support exact retries. Use `GET /admin/people` or `GET /admin/classes` with `externalId` or `googleId` to look up IDs.
- `PUT /admin/classes/{classId}/teachers/{teacherId}` grants access. `PUT /admin/classes/{classId}/learners/{learnerId}` enrolls a student. Use `DELETE` at the same path to remove the membership. Inspect `GET /admin/classes/{classId}/roster` to confirm. Existing assignments retain their original recipients. Membership is checked on access.
- `PATCH /admin/people/{personId}` with `{"active":false}` ends memberships and access and removes credentials and SSO links. Reactivation needs explicit re-enrollment and new sign-in credentials. Review activity as described below.

## Audit school activity

An administrator or their delegated agent can read `GET /admin/activity`. For example, `?role=teacher&delegated=true&action=assign&outcome=201` shows assignments made by teacher agents. Each event identifies the staff member or learner by `personId` and role, along with the agent name for delegated activity. It includes the request ID, time, action, class, applicable resource ID and HTTP outcome. The response excludes credentials and student answers.

- Filter by `personId`, `role`, `delegated`, `agentName`, `action`, `classId`, `requestId` or `outcome`. All matches are exact. To find a specific request, use its `X-Request-ID` response header. Include offsets on `start` and `until` timestamps. The interval includes the start and excludes the end.
- Use `limit` from 1 to 200 and pass `nextCursor` as `cursor` with the same filters until it returns null. Rows are ordered by event ID. Supply `action=admin_activity` to inspect the audit reads themselves.
- Coverage includes authenticated API activity, denials after authentication and successful local and OIDC sign-ins. Anonymous failures are outside this feed. Retain appropriately protected infrastructure logs for broader operational oversight.

## Sign in a child

[Code.org](https://support.code.org/hc/en-us/articles/22047054952973-Student-Account-Creation-Picture-Passwords-Secret-Words) uses picture passwords with young learners. [Learning A-Z](https://help.learninga-z.com/en/articles/13745048-setting-resetting-student-passwords) supports one or two pictures. [DreamBox Math](https://dreamboxlearning.zendesk.com/hc/en-us/articles/27281650781715-DreamBox-Math-How-Students-Sign-in-on-a-Computer-Educators) notes the risk of guessing a picture password. The TypeScript school service issues one private card per student in the school. The student never has to pick a name from a class roster. Two students with identical names stay distinct. Confirm ambiguous identities against school records before handing out cards. No model decides who a child is.

1. A personal teacher for the class or a personal school administrator sends `{"mode":"icons"}` or `{"mode":"pin"}` to `POST /classes/{classId}/learners/{learnerId}/card`. The response contains an eight-character join code and a four-picture sequence or six-digit PIN. Convey them privately, ideally separately. Reissue to replace a lost card. Replacement immediately invalidates the previous card and its sessions.
2. Use `POST /auth/join` with `joinCode` and either `pin` as a string preserving leading zeros, or `icons` as an ordered list of four names. Repetition is allowed. The palette is `sun moon star cat dog fish apple tree bus ball house book flower bird shoe key`. Use the same icon design on the card and sign-in screen.
3. On the TypeScript service choose **Print cards for this class** or have a teacher agent call `request_cards`. Only a signed-in person can generate or replace cards. Print and hide the sheet promptly. Set **Card expiry** in Administration to a final day in UTC or leave it blank for one year. Existing cards retain their original expiry. New cards follow current enrollments across the school. Withdrawing from the last class revokes the card and card sessions. Earlier class-specific cards stay limited to that class until replaced. The Python reference retains class-specific cards. Sessions last at most two hours or until card expiry. On shared devices, sign out between students.

Treat picture sign-in as a supervised classroom option. A copied card with the secret can be used by another person. Use school SSO and appropriate supervision when stronger identity assurance is required.

## Optional school single sign-on

The operator can configure one trusted OpenID Connect issuer per deployment. Register a confidential web application supporting the authorization code flow, PKCE S256, HTTP Basic client authentication and RS256 or ES256 signed ID tokens. Configure these values through the server's secret manager.

- `OQ_OIDC_ISSUER` is the exact HTTPS issuer with OpenID discovery.
- `OQ_OIDC_CLIENT_ID` and `OQ_OIDC_CLIENT_SECRET` identify this application. Keep the secret server-side.
- `OQ_OIDC_REDIRECT_URI` is the exact registered sign-in **page** URL, with no query or fragment. Use HTTPS except for local development on localhost or 127.0.0.1.

A personal administrator must first verify the provider's subject for this client and call `PUT /admin/people/{personId}/oidc` with `{"subject":"provider-id"}`. The link uses school, issuer and subject. Email and name never create a link. An administrator may link their own account. Removing a link via `DELETE` revokes that person's sessions and delegated grants. Revoke existing sessions here when an account is disabled upstream.

`GET /auth/oidc` reports whether configuration exists. `POST /auth/oidc/start` with `schoolCode` returns `authorizationUrl` and a separate `proof`. Standalone API clients must protect this proof. The TypeScript school browser flow keeps it in a separate five-minute HttpOnly cookie and omits it from the JSON response. On return, take `code` and `state` from the query and immediately remove the query from browser history. For `POST /auth/oidc/finish`, send the code and state. Standalone clients also supply their proof. The school page sends the cookie automatically. The challenge is valid once for five minutes. Avoid access logs, analytics and external resources on callback pages. [Authlib](https://docs.authlib.org/en/latest/client/starlette.html) handles the [OpenID Connect](https://openid.net/specs/openid-connect-core-1_0.html) exchange and token validation. A learner using SSO can access all of their active classes.

## Administrator access and recovery

From **Class access**, open **Administrators** to issue a private, single-use invitation. Hand the invitation to its intended recipient privately. Only a different signed-in administrator can remove an account. Removal ends the entire account's access and revokes its sessions and agent grants. Agents cannot issue invitations or remove administrators.

Choose **Results** beside a class for a read-only view. The administrator API and authorized delegates can read assignments, grids, progress and attempts across this school. The service audits reads. To change results, switch to the teacher role for a class you teach.

If all school administrators are locked out, the operator should first verify the school's recovery contact through an independent channel and record the authorization. For an existing local administrator, use a private operator terminal configured with the school's database. In `school-ts`, point `OQ_BOOTSTRAP_FILE` at an owner-only JSON file (mode 0600) with the exact `schoolCode`, `username` and a new random `password` of 15–256 characters. Run `npm run setup -- recover`. The transaction resets that existing administrator's password and lock, clears outstanding reset links and revokes sessions and agents. It cannot create or promote an account. Remove the file, deliver the password through a verified private channel, have the administrator change it and confirm sign-in. For identity-provider access, also recover the account with the provider.

## Import a roster in the school edition

An administrator can choose **Import roster** and preview files. Choose **Student list** for a CSV with headers `name,class,id`. The ID column is optional. Supply the same stable ID across classes, moves or name changes. Without IDs the importer uses the name and class together. Resolve duplicate names before applying.

For API clients send `listCsv` alone to the endpoint below or use the four files. Review `skipped` and `changes`. A personal administrator may send selected change IDs as `acceptedChanges` on apply. A new membership can be an extra class or a move. Choose **Withdraw** only for a true move. **Decide later** keeps both enrollments and asks again on reimport. **Keep enrolled** sends the move ID in `declinedMoves` and remembers that choice for this student, old class and incoming set of classes. A different destination can prompt again. Unchecked names stay unchanged. Agents cannot accept or decline these changes.

## Import OneRoster 1.2 CSV

This is a single-school additive import of four [OneRoster 1.2 CSV](https://standards.1edtech.org/oneroster/specifications/standards/v1p2/csv) extracts. Active rows can include status and dateLastModified. The school service lists unused roles, inactive accounts, out-of-date enrollments and invalid rows by file and line. Remove passwords before importing. Send CSV **text** as JSON fields to `POST /admin/imports/oneroster`. Include `schoolSourcedId`. The first applied import binds the school to that identifier. Each file must have a unique `sourcedId` on each row and the following additional columns.

- `usersCsv` — `givenName`, `familyName`, `enabledUser` set to true.
- `rolesCsv` — `userSourcedId`, `orgSourcedId`, `role`.
- `classesCsv` — `title`, `schoolSourcedId`. Optional `subjects` defaults to General.
- `enrollmentsCsv` — `userSourcedId`, `classSourcedId`, `schoolSourcedId`, `role`.

Each extract supports up to 10,000 rows and two million characters. The [integration test](../tests/test_directory.py) includes a complete synthetic request. Preview first by omitting `apply`. Review the proposed counts and `duplicateNameCount`. Matching uses source IDs. A conflicting class, role or inactive record requires directory review. Repeat the request with the returned `previewId` and `apply:true` to commit atomically. If relevant records changed, preview again. Missing rows never remove access. Withdraw or deactivate explicitly.

## Import an offline Google Classroom course

An administrator can send a local JSON snapshot to `POST /admin/imports/google-classroom`. No Google account credentials are accepted. Provide one active [Course](https://developers.google.com/workspace/classroom/reference/rest/v1/courses) in `course` and the combined [students.list](https://developers.google.com/workspace/classroom/reference/rest/v1/courses.students/list) and [teachers.list](https://developers.google.com/workspace/classroom/reference/rest/v1/courses.teachers/list) responses in `students` and `teachers`. Combine all pages offline and omit the exhausted `nextPageToken`. Verify that these records belong to the selected school. A snapshot cannot prove its source.

Use only the stable course ID, title, optional section and active state, plus each member’s course ID, user ID, matching [profile ID and name](https://developers.google.com/workspace/classroom/reference/rest/v1/userProfiles). Avoid email addresses, enrollment codes, photos and unrelated fields. This example shows a complete reduced snapshot.

```json
{
  "course": {
    "id": "4321",
    "name": "Science",
    "section": "A",
    "courseState": "ACTIVE"
  },
  "students": {
    "students": [{
      "courseId": "4321",
      "userId": "111",
      "profile": {"id": "111", "name": {"fullName": "Robin Lee"}}
    }]
  },
  "teachers": {
    "teachers": [{
      "courseId": "4321",
      "userId": "222",
      "profile": {"id": "222", "name": {"fullName": "Taylor Young"}}
    }]
  }
}
```

The service uses the same preview, approval and additive writes as OneRoster. It handles one active course with 1–5,000 students and 1–100 teachers per request. The title combines the name and section and must fit 180 characters. New Google sections use General as the subject. Google IDs are school-local and distinct from OneRoster IDs and SSO links. Importing a roster grants **no sign-in credential**.

## Review ambiguous records

Both adapters flag repeated names and matching directory labels when a stable source ID is new. Comparison normalizes case, Unicode and whitespace. It can miss nicknames, spelling changes and course titles written differently. Preview counts are upper bounds until decisions are applied.

1. If `review` is nonempty, pause the agent. A human administrator should compare each incoming `sourceId` against the school roster. A name alone cannot establish identity.
2. For each flagged row, explicitly choose `create` for a separate record or `link` for a verified candidate with `canLink:true`. If unsure, leave the import unapplied.
3. Submit the original request with `apply:true`, the unchanged `previewId` and a `decisions` list using the personal administrator session. The example below is one decision. Replace the UUID with an ID returned in that row's candidates.

```json
{
  "kind": "person",
  "sourceId": "111",
  "action": "link",
  "existingId": "fdad40a5-1a59-48c2-b98b-96edfbb0faab"
}
```

Use `{"kind":"person","sourceId":"111","action":"create"}` for a separate person. Use `"kind":"class"` when reviewing a section. Each candidate can be linked only once per source. The import rejects unlisted targets, duplicate links and stale previews. Existing inactive records and withdrawn memberships require separate action. When a school imports Google Classroom followed by OneRoster, an approved class link fills the SIS ID and adopts the OneRoster subject. See the [two-way reconciliation tests](../tests/test_google.py).

## Showing the answer

The school service accepts an optional plain-text `explanation` when authoring a question. Choose **Show correct answers** under **Timing and answer settings** or set `answerRelease` when assigning. The score schedule stays separate.

- Practice defaults to `question`. A correct answer or the last allowed try unlocks that question. Unlimited attempts have no last try.
- Assessment defaults to `closed`. Wait for every recipient's closing time or timer to expire, or explicitly release scores. A due date alone is a reminder. In practice, `closed` waits for closure even if grades are released.
- Both modes accept `complete` for individual completion or `never` to withhold solutions.

Students receive only released solutions to questions they answered. Written work can have an explanation but its marking rubric stays private. Teachers can expand **Questions and answer key** in the grid.

## If a student's connection drops

Keep the quiz open when you see **Not saved yet. We'll keep trying.** You can keep editing a draft. Once you press **Submit**, the answer stays on screen while Open Quiz retries the same submission. A lost confirmation won't cost another attempt. If another device changed the draft, reopen the assignment to see its saved version.

Wait for **Draft saved** or confirmation of your answer before leaving. Unsaved work stays in this page's memory, so closing or refreshing the page while offline can lose it. The timer and closing time still apply.

## Student accommodations

On a student's page, choose **Accommodations**. Set extra time as a percentage or a fixed number of minutes and choose whether the student may paste even when pasting is blocked for the class. These settings apply across classes at this school when a new assignment is created. Existing assignments keep their settings.

For one quiz, select the student's name in the response grid, then choose **Adjust for this quiz**. Extra minutes are added to the original time limit. The teacher's closing time still applies. Percentages round up to a whole minute. A 15-minute quiz with 50% extra time lasts 23 minutes. Untimed work stays untimed. The existing limit of 1,440 extra minutes applies.

Teachers and their full-access agents can use `GET` or `PUT /classes/{classId}/learners/{learnerId}/accommodations` in the school API. Send all three values, for example `{"extraPercent":50,"extraMinutes":0,"allowPaste":true}`. Set both numbers to zero to remove extra time. Use `GET` or `PATCH /classes/{classId}/assignments/{assignmentId}/learners/{learnerId}` for one assignment. ID-only agents cannot read or change a student's accommodations. They can still pause and resume a quiz.

## Manage students on a live assignment

Select **Manage students** on the assignment. Pick a student to add them, remove them, set their dates, restart the quiz or inspect earlier attempts. Removing a student hides the work and excludes their marks from current results and exports. Adding the student back restores their saved work, timer and settings. An individual follow-up stays with its original student.

On a whole-class assignment, you can include future students. This is off by default. It applies to students who join after you switch it on, including roster imports. It skips cancelled and closed assignments and respects manual removals. Existing quizzes from older versions offer the switch if every current student already received the quiz at upgrade time. Add anyone already missing individually.

A due date is a reminder. The closing time stops submissions. Set either date for one student, or select **Keep open until due date** if the new due date is later than closing. Clear a date to use the class setting. Timers still apply.

Restarting gives one student a fresh quiz and timer, keeping the same questions and accommodations. Only the current attempt counts in grades, progress and follow-up suggestions. Earlier answers, marks and drafts stay in the student's history and school export until the school deletes the records. The teacher must release new marks again on manually released quizzes.

### Teacher API

- Send `wholeClass: true` and `autoEnroll: true` when assigning, or update `autoEnroll` with the current assignment `version`.
- Use `PUT` or `DELETE` at `/classes/{classId}/assignments/{assignmentId}/learners/{learnerId}` to add or remove one student. Both operations are safe to retry. On this same path, `PATCH` accepts `dueAt` and `closesAt` with a time zone. Omit a field to keep it or use `null` to restore the class value.
- Append `/restarts` and use `POST` with the student's current `runNumber` from the grid. A stale number returns 409. Use `GET` for read-only earlier attempts. ID-only agents can restart a quiz but cannot read the archived answers.
- Student clients send the practice response's `runNumber` with drafts and submissions. It defaults to 1 for existing clients. After a restart an old tab must reload the assignment before submitting.

## Correct an assigned question

Open the assignment and choose **Correct this question** in Questions. Enter the new answer using the same controls students see, award credit to everyone or leave the question out. Preview the count before applying. The correction affects just this assignment. You can restore a question under **Left out** by giving it a key again.

The TypeScript school API exposes `preview_correction` and `correct_question` to teachers and their full-access agents. Send `POST /classes/{classId}/assignments/{assignmentId}/items/{itemId}/corrections/preview` with `{"action":"key","rubric":["b"]}` for a choice, or use the corresponding submission format. For `credit` and `omit`, send a null rubric. To apply, send the same body with the returned `preview` value added to `POST` at the same path without `/preview`. A 409 means the preview needs refreshing.

The count is of changed first marks, including credits without a submission. Every try in the current quiz attempt is rescored for a new key. Archived attempts keep their previous scores. Manual marks take priority until cleared. Leaving a question out excludes its marks from scoring and keeps the original work and reviews. With no questions left there is no score to export. Credits count towards completion without adding student attempts. The original mark is visible when inspecting an answer on the grid. Corrections are recorded with the acting credential and time.

## Export grades

A teacher or their agent can call `POST /classes/{classId}/assignments/{assignmentId}/exports/oneroster` with the receiving system's `categorySourcedId` and `academicSessionSourcedId`. When the assignment lacks a due date, provide `fallbackDueDate` as `YYYY-MM-DD`. Dates use UTC.

Save `lineItemsCsv` as `lineItems.csv` and `resultsCsv` as `results.csv` for an existing OneRoster gradebook. Both use bulk column names and stable identifiers. The receiver must already know the referenced school, classes, students, academic sessions and categories. Confirm those IDs before importing. This service exports two extracts on request. It does not transmit grades or provide a complete district ZIP, delta feed or certified sync.

The export includes fully answered, released work for current members and counts unfinished or withheld work as `pending`. Scores use the first attempt per item with the latest teacher correction, out of the number of items. Missing source IDs or unsafe spreadsheet cells stop export. Treat outputs as confidential student records.

## Operational limits

- Five wrong passwords or card secrets lock that account or card for 15 minutes. An additional shared limit of 240 sign-in requests per minute applies per network peer. Set trusted proxy handling deliberately. Keep sign-in bodies and bearer credentials out of logs. Deploy behind HTTPS with request-size limits.
- Passwords and card secrets use salted scrypt with the [OWASP 32 MiB configuration](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Keep backups, credentials and the database restricted to authorized operators.
- Before using real student data, validate the selected identity provider and school information system with synthetic accounts. Establish account recovery, data retention, auditing, privacy review and incident response. Local tests exercise a simulated provider with signed claims and temporary PostgreSQL. They do not certify any external integration.

### Starting a school year

In Classes, archive the outgoing sections before importing a new roster.
Open Archived classes to read results or reopen a class. The class, membership
and work remain stored. Students cannot open an archived class. Active classes
may reuse last year's roster IDs. If an ID is already in use, archive that
class first before reopening the older one. Use stable student IDs across years.
Reactivating an account does not enroll it automatically. Confirm membership
through the roster or enroll the student explicitly.

Administrators and their agents have `archived_classes` and `set_class_archive`.
Past results include former students marked as having left. Current rosters and
gradebook transfers still include only current students.

### State mathematics standards

In the administrator view, open Math standards, choose a state and select Install
standards. An administrator's agent can use `math_frameworks` and
`install_math_framework`. The underlying endpoint is `GET` or `PUT`
`/api/v1/admin/math-standards`. The PUT body takes a state code such as
`{"state":"TX"}`. A school can change its selection without removing previous
alignments. Public reference definitions are shared by the installation.
Each school's selection is private to that school. Teachers can search
`/api/v1/standards?jurisdiction=Texas&subject=Mathematics` and use the returned
release and standard IDs when authoring questions. No previous work is
automatically tagged.

Class and learner progress include `unalignedAnswers`, the number of submitted
answers in the filtered report that lack a verified primary standard. This
includes local labels. It excludes synthetic credits, omitted questions and past
runs. It covers all pages, so read it once even when the list is empty. The
response grid also shows this count when positive.

The [public data](../NOTICE.md#state-mathematics-frameworks) works offline.
The catalog uses the current mathematics framework for each state and D.C.
as identified in v1.18.0. It excludes organizational headings. When the
normalized type is absent, it accepts source types Standard and Process Standard.
Eight Pennsylvania practices lack a source code and use their Learning Commons
ID instead. The pack preserves each record's attribution and license.

To reproduce it, download the two public exports
[nodes](https://cdn.learningcommons.org/knowledge-graph/v1.18.0/exports/nodes.jsonl)
and [relationships](https://cdn.learningcommons.org/knowledge-graph/v1.18.0/exports/relationships.jsonl)
into the same directory. Run `.venv/bin/python school-ts/prepare_state_math.py DIRECTORY`
from the repository root, substituting that directory. It verifies both file
hashes and stores each state's rows as a gzip-compressed, base64-encoded JSON
array of ID, code, description, attribution and license.
