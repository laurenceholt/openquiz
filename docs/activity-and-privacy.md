# Activity and agent privacy in the TypeScript school service

## Viewing the history

Sign in as a school administrator. Expand **Activity log** on the Class access page. Select **User events** or **Agent actions**. Select an entry to see its time, request ID, person ID, and applicable class, assignment or question IDs. The initial view shows 30 entries. Use **Older events** or **Refresh** when needed. There is no background polling.

The same feeds are available to administrators through the HTTP API and the TypeScript MCP bridge.

| Feed | HTTP GET | MCP |
| --- | --- | --- |
| People | `/api/v1/admin/events/users` | `user_events` |
| Delegated agents | `/api/v1/admin/events/agents` | `agent_events` |

Both are school-scoped and ordered by descending event ID. Use optional UUID filters `personId`, `classId` or `assignmentId`. To page, set `limit` from 1 to 200 and pass the last page’s `nextCursor` as `before`. The legacy `/admin/activity` filters remain available. A new request to read the log is itself audited.

## Interpreting an entry

- The service records authenticated operations, including reads, failed requests and writes. Authority comes from the credential, so agent callers cannot post interactions as a person. A server event records the operation, server time, request ID and HTTP outcome. Sign-ins that issue a session have their own entry. A missing or invalid credential cannot establish an actor. Failures before authentication and service outages can leave gaps.
- A browser event marks a signed-in interaction such as viewing a question, changing an answer, using a math shortcut, leaving the page or opening a dialog. Some controls use generic button, link or field events. A submission attempt is distinct from the server accepting a response. The audit does not copy typed values, PINs, clipboard contents, URLs, passwords or raw answers. Scoring and drafts continue to store work in the ordinary school database.
- The school client sends small batches to `POST /api/v1/me/events` after interaction. Batches have a unique ID per observation. A repeated ID under the same credential is ignored. Client times can be inaccurate and an offline or suspended device may lose observations. The log stores both the browser time and receipt time. The browser can report observations, never grant credit or change a grade through this endpoint.
- A visibility change can generate a browser observation **and** a server signal. For the departure count use the teacher grid, which deduplicates repeated hidden signals within a five-second bucket. A phone lock, app switch or browser tab change can all hide the quiz. This gives no information about other tabs or intent.
- Earlier API records remain visible. Browser observations and signal labels start with this release. There is no retrospective reconstruction. Events stay in the school database. The school decides how long to keep student records. Open Quiz never deletes them automatically. See [Student records](#student-records) for the administrator workflow and backup limits.

## Running a school with ID-only agents

The policy is opt-in, off by default. The school operator controls `organization.agent_ids_only` directly in PostgreSQL. An agent grant cannot change it. With an authorized parameterized database client, the operator sets the policy for one school using its UUID in the first parameter.

```sql
UPDATE organization SET agent_ids_only = true WHERE id = $1::uuid
RETURNING id, agent_ids_only;
```

The next authenticated request picks up the setting, including existing teacher and administrator grants. Personal sessions keep their existing school and class permissions. Reconnect an MCP client to refresh its advertised tool list. Check `GET /api/v1/me` with a delegated credential for `idsOnly` and `allowedOperations`. The server still enforces the role and class scope on every request.

The service permits reviewed operations and builds a new response from selected structured fields. These include UUIDs, counts, correctness, approved action codes and timestamps. An agent can identify a learner by UUID, inspect results and assign work. Names, external IDs, class and assignment titles, free text, answer contents and arbitrary labels are excluded. Roster exports, unrestricted question previews and unreviewed endpoints are blocked. Complex cursors containing text are withheld. A response with `hasMore: true` and a null cursor indicates that limitation.

Use only the TypeScript service for these schools. Do not expose the earlier Python reference service against the same school database. The policy governs what leaves Open Quiz through a delegated credential. It cannot remove information already sent or protect a name supplied separately in a prompt, a personal session, or another connected system. For a named request, have the teacher select the student locally and send only the resulting UUID to the agent. IDs still link activity over time.

See [the API authorization and separation tests](../tests/test_activity_ts.py).

## Selecting a student before speaking to an agent

A signed-in teacher opens **Ask agent** on a class or student page. The picker searches the roster already fetched by the teacher's personal session. It accepts names and ID fragments in either direction. It displays a full ID for each result and requires an explicit choice. Its separate policy check uses the personal `GET /api/v1/me` endpoint, which reports `agentIdsOnly` for teachers. The query and selected label are not part of that request or the activity journal.

**Copy request** constructs a fixed task with a validated class UUID and learner UUID. It copies no credential, class title, answer, student name or free-form text. The teacher chooses where to paste it. A separately authorized agent uses its own grant. The copied text grants no permissions. For follow-up work, the request asks for a proposal and teacher confirmation. The service still gives a teacher's agent its usual write authority. This confirmation is a request to the agent, not an additional authorization check.

For a no-names policy, enable the school restriction above. The picker works with either setting and displays the current policy. Giving an agent the teacher's personal browser session, screen access or a named chat message defeats this separation. A private client integrating the same workflow should resolve a roster choice **before** building the model request. A tool the model calls with a name would expose that name first.

## Reviewing returns to a question

Select a student under **My classes** and choose **Review tab returns**. This loads one report on request. The corresponding teacher endpoint is `GET /api/v1/classes/{classId}/learners/{learnerId}/return-activity`. The TypeScript MCP bridge exposes `return_activity` on compatible servers. The authenticated teacher or agent must have an active class assignment and the learner must be enrolled.

- The last 30 days of server-confirmed answers supply the denominator. A question is an assignment and item pair. Repeated attempts count once.
- A paired hidden and visible event on the same question and login counts as a return. A new view, page exit or different item breaks the sequence. We capture the first nonempty edit after a return, or a choice selection. No typed content goes into the activity log.
- The initial review window is 10 seconds from return to edit or selection and 60 seconds from return to sending the answer. These are product defaults. They have no established diagnostic significance. The event's ID must match a stored submission for the learner, assignment and item within two minutes of event receipt. Timing intervals use the browser clock and the submission timestamp is from the server.
- Only the latest qualifying sequence for each question appears. A missing event, a device suspension, a disconnected browser or client clock changes can affect the report. Older responses may predate the new observations. Browser events can be manipulated. This report cannot reveal where attention went or why. Neither grading nor student feedback depends on this data.

## Student records

The school authorizes removal under its own policy. Open Quiz keeps student records until an administrator requests deletion. Deactivation or withdrawal stops access while retaining records. Use those options if the change might need to be reversed. Expiration of a sign-in or confirmation does not delete school records.

In the TypeScript school edition, sign in as an administrator and open **Class access → Student records**. Verify the selection by name and ID. Check the student count, number of assignments and responses. Review the effect and cancel if the scope is wrong.

- **Review export** downloads a single student's records as an offline, printable HTML document or JSON. Open the HTML in a browser. Protect the file as you would the original records. It includes roster and identity links, accommodations, access and sign-in history, assignments and questions, drafts, submissions, grades, corrections, teacher reviews and recorded activity. It omits credentials and authentication secrets, assessment answer keys and classmates' work. There is no server-side export file.
- **Review student deletion** removes the student across this school, including inactive memberships, outside identity links, accommodations, cards, sessions, drafts, answers, marks and linked events. It removes assignments specific to the student, including follow-ups. A shared assignment stays available to the remaining learners. Its averages and reports are computed from their remaining results.
- **Review class deletion** removes every assignment in the selected class, including cancelled work, all associated submissions, grades, averages, assignment launches and linked events. It keeps the class, memberships, cards, reusable quizzes, question bank and work in other classes.

For either deletion, type **DELETE** and choose **Permanently delete**. There is no undo. An administrator audit event records the action, time, request ID, outcome and acting credential without the removed subject, name, ID or content. Other school activity remains. The operation follows stored relationships. It does not search unrelated prose for names. Check separately for personal information copied into shared materials, exported files, other systems or provider logs. Remove obsolete source roster entries before re-importing.

### Administrator API

An administrator or their authorized agent sends `POST /api/v1/admin/records/prepare` with a target UUID in `targetId` and an `action` of `export_student`, `delete_student` or `delete_class_work`. An agent gets a review link and no confirmation secret or records. The link selects a target after sign-in. It cannot execute the action. The agent connector exposes only `prepare_records` for this workflow.

A personal administrator session reviews the current scope through the same endpoint. To confirm, the personal session posts `targetId`, the returned `confirmation` and `confirm` to `/api/v1/admin/records/{action}`. The confirmation word is `EXPORT` or `DELETE`. The one-use confirmation is tied to the session, target and action, expires after ten minutes and is replaced by a new preview. Changes to the target identity, assignment selection, registrations or submitted response IDs require another review.

### Backups and restoration

Deletion removes records from the active database at transaction commit. Database backups, replicas under recovery and point-in-time restore history can still contain earlier copies, including identifiers and answers. The operator must confirm the longest time those copies can be recovered. **The backup period is unknown until confirmed.** The school edition can display the operator's confirmed period in days through `OQ_BACKUP_RETENTION_DAYS`. This setting describes the infrastructure and does not schedule deletion or control backup expiry.

Before using real data, document the confirmed duration and who handles requests. Keep any required restoration instructions under separate, restricted school control. After restoring an older backup, isolate it, reapply authorized deletions and verify them before reopening access. The anonymous deletion entry alone cannot identify records to remove. Operators handle copies outside this database under the school’s policy.
