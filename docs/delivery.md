# Assigning, answering and reviewing

The API and browser share the same scoring and access checks. A student receives response controls and the published presentation. Keys, rubrics, authoring data and classmates’ activity stay on the server. All paths below start at `/api/v1`.

## Assign

Create a reusable [quiz revision](authoring.md), or choose item revision IDs directly. Post to `/classes/{classId}/assignments` with an idempotency key and a body like this. Replace the sample UUID with the saved quiz revision.

```json
{
  "title": "Ratios check",
  "wholeClass": true,
  "quizRevisionId": "42284a97-d746-466e-89d2-d7b381d3e2c0",
  "mode": "assessment",
  "scoreRelease": "manual",
  "timeLimitMinutes": 20,
  "shuffleItems": true,
  "blockPaste": true
}
```

- Substitute `learnerIds` for `wholeClass` for individual or group work. Substitute `itemIds` for `quizRevisionId` for one-off work. Assignments keep their original revisions and recipients.
- `opensAt` and `closesAt` set enforceable boundaries. `dueAt` is a reminder. Send offset-aware timestamps. PATCH an assignment with its current version and the dates to change. A null date clears it. This also supports title changes, cancellation and reopening.
- For automatically scored work, practice supports `maxAttempts` per question. Immediate scores are the default. Assessment allows one submission per question and defaults to scores on completion. Manual release withholds correctness until a teacher or authorized tool releases it. The player uses first answers for marks. A retry in practice can show success without replacing the first score.
- On an assignment, PATCH `/learners/{learnerId}` to set `paused`, `extraMinutes` or `allowPaste`. Pausing blocks further work. The clock keeps running, so add extra minutes where appropriate. Reopen the work to load changed controls. The server checks deadlines on writes even if the local countdown is stale.

## Show your work

In **Assignment details**, expand **Questions selected** and check **Let students show their work** only for the questions you choose. The boxes start unchecked. This setting applies to the new assignment only, in practice or assessment. A written response already has its own answer box.

When creating an assignment through the teacher or agent API, send `workingItemIds` with the IDs of the automatically scored questions that may include steps. For example, to enable only the second question, send `workingItemIds` containing the second ID from `itemIds`. For a saved quiz, use the item IDs in that quiz revision. The assignment returns the enabled IDs in question order. Send `[]` to turn off all boxes. Omitting the field preserves explicit question-level opt-ins, which default to off.

## Play

The student uses `/classes/{classId}/practice`. Timed work first requires an explicit start. The server returns the existing deadline on another device. Drafts use a version per student and question. Answer submissions use a unique submission ID. Results use null for withheld marks so a pending score never appears as a zero. Mathematical scoring uses [fixed rules](math.md). There is no AI tutor, generated response or model call in the player.

For a question with [optional working](authoring.md#optional-working-with-an-automatically-scored-answer), send an optional `working` string of up to 8,192 characters beside `answer` in drafts and submissions. For example, a student can submit `"answer": "24"` with `"working": "32 ÷ 4 = 8. Then 3 × 8 = 24."` along with the item and submission IDs. Keep both fields unchanged when retrying a submission ID. Steps alone cannot submit an answer. Handing in a blank with a draft still follows the usual blank policy.

The teacher opens the student's cell in the grid to see the first submitted steps under **Work (unscored)**. The grid API includes `working` on that answer, and the attempts API associates each set of steps with its own attempt. A restart keeps the earlier work in restart history. ID-only agents do not receive free text. School export and deletion cover these records along with the corresponding answers and drafts.

With paste blocking enabled, the player prevents pasting and dropping in the question area. It covers an active question after a tab switch. A student can resume without penalty. The API accepts a narrow list of event names. It never receives the contents of the clipboard or other tabs. Duplicate event types within a five-second bucket may be counted once.

## Review

Open an assignment as a teacher. The grid shows first marks, pending questions and per-question totals. Select an answered cell for the response. The school edition lets a teacher choose a fixed message or correct a mark. Reviews are appended to history. An agent can apply a structured score correction without changing the teacher's message. Do not use a model to grade work or generate student feedback.

- GET `/classes/{classId}/assignments/{assignmentId}/grid` is a snapshot. The school player listens to authenticated `/events` for change notifications and reads a fresh grid. The public demo has a manual refresh button.
- PUT `/reviews/{responseId}` on the assignment to record a review. A personal teacher can set a feedback code. Agents cannot choose or erase student messages. POST `/release-scores` to release results. Release is irreversible.
- GET `/classes/{classId}/components/progress` for evidence from explicitly tagged Learning Components. For standards use class and learner progress. Use question families when counting independent evidence. See the [agent guide](agents.md) for follow-up practice.

## Integrity and interpretation

Leaving a tab may reflect a notification, an accessibility tool or an accident. Counts are incomplete and have no effect on a score. Browser restrictions cannot establish who answered a question. Prefer equivalent variants, shuffled order, delayed feedback and short teacher follow-ups where a response warrants a check.

For managed devices only, [GoGuardian documents AI prompt visibility](https://docs2.goguardian.com/products/admin/ai-activity-prompt-visibility) on supported web services. Seeing a prompt and reply may help a human investigate. It cannot prove use of the answer. An independent device stays outside that view. The optional [Open Quiz Focus extension](../guard/README.md) can block outside links and bring a student back to the quiz tab during an active session. It does not inspect searches, answers or traffic, or make automatic accusations.

## Finish with blanks

Students can use **Finish** to see the number of blank questions, then cancel or confirm **Hand in**. Only submitted answers count. The student endpoint is `POST /classes/{classId}/practice/{assignmentId}/finish` with the current `runNumber` and `blankCount`. A changed count or a teacher restart invalidates an old confirmation. Submitting every answer still finishes automatically.

A timer or closing time ends the quiz even if the browser is closed. A due date alone does not. Giving more time can reopen expired work. A confirmed hand-in requires a teacher restart. The student list and review report `finished` separately from `answeredCount`. Teacher assignments list explicitly handed-in and expired runs in `endedLearnerIds`. Blanks produce no invented responses or attempts. Existing release settings still apply.

## Mark and release written work

An assignment containing a written question uses manual release. In the results grid, choose **Mark**, read the response and rubric, enter points, then **Save review**. The teacher API equivalent is `PUT /classes/{classId}/assignments/{assignmentId}/reviews/{responseId}` with e.g. `{"points":3}`. A score of zero is a real mark. A blank earns zero after hand-in or timeout. The class average includes these quizzes, including a completely blank quiz. It excludes unfinished work and submissions still waiting for a mark. Each other question is worth one point.

When all submitted writing is marked, choose **Release scores**. Until release students see **Waiting for your teacher** and the grade export omits their result. Late responses and revised marks need another release. The teacher's average uses completed, marked work as soon as it is marked. Standards reports exclude unmarked writing and report earned and possible points separately from counts of fully correct answers.

## Read a prompt aloud

Leave **Allow read-aloud for questions and choices** checked when assigning, or send `readAloud: false` to disable the built-in Listen buttons for a reading assessment. This setting leaves the student’s own screen reader available. Activate a button with Enter, Space or touch. Activate it again to stop. The player reads the visible prompt, accessible diagram descriptions and individual choices. It does not read student responses or keys.

The player only selects an English speech voice the browser identifies as local. If none is available, check the device’s downloaded speech voices. There is no network voice fallback. When authoring, check that diagram descriptions describe visible information without giving away hidden labels.

For device acceptance, use a fictional school on a Chromebook with ChromeVox and on iPad and iPhone with VoiceOver. Check question and choice names, keyboard navigation, touch, stopping and restarting, and confirm that playing a choice does not select it. Listen for “one third”, “x squared”, table headers with their values and the marked ticks on a number line. Repeat with the checkbox cleared and confirm that normal screen reader navigation still works.
