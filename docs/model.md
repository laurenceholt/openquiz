# PostgreSQL data model

The application follows the [CEDS IDS v14](https://github.com/CEDStandards/CEDS-IDS/releases/tag/v14.0.0.0) logical model for the concepts it uses. The [migration](../migrations/001_core.sql) is authoritative for local storage. The [source field inventory](ceds-profile.json) is a planning reference including fields that are still unimplemented. Full IDS export, required-field checks and reference-ID translation remain future work.

## The local projection

| CEDS concept | Open Quiz storage |
| --- | --- |
| Organization and Person | One school per local identity, with a local UUID and an active flag. |
| CourseSection, OrganizationPersonRole | Each teacher or student can have many active classes. The first release uses one school role per identity. |
| CompetencyFramework, CompetencyDefinition | The Learning Commons release and ID identify a node. Keep local subject, jurisdiction, code, summary and attribution. |
| CompetencyDefAssociation | Connect revisions to standards and keep the publisher label, review status and a primary flag. |
| AssessmentItem, AssessmentItemPossibleResponse | Use immutable revisions, stable family IDs, structured options and a separate private scoring key. |
| AssessmentForm and section items | One ordered section per assignment. Bind the revision and primary alignment at assignment time. |
| AssessmentRegistration, AssessmentParticipantSession | Snapshot the assigned learners. Create one resumable logical session for each learner on the first finalized response. |
| AssessmentItemResponse | Store the submitted JSON, exact attempt number, normalized binary score and timestamp. Project to IDS only after checking field limits. |
| AssessmentResult | Compute current aggregates from attempts. No independent mastery record exists. |

Users never select a school or actor in a request body. The API finds both from the authenticated principal. Composite database references protect school, class, assignment and learner relationships. Administrative teacher membership changes, credential revocation and active writes use transactions and [row locks](https://www.postgresql.org/docs/current/explicit-locking.html). A revocation that waits for an already authorized transaction cannot undo that transaction.

## Extensions

- Credentials store digests of random bearer secrets. Agent credentials refer to the owning administrator or teacher. Class membership remains live. An audit event records the request ID, action, time, credential, status and applicable class or resource. The class activity feed shows successful teacher and agent assignment actions. It omits unrelated account actions and rejected requests.
- A primary alignment must be approved or explicitly marked demo before an item is searchable or assignable. Unpublishing prevents new assignments. Pinned revisions remain deliverable to existing recipients. Amend content by creating a new revision. Keep the original family ID when changing a variant.
- Learning Commons links distinguish crosswalks from learning progressions. Identifiers for similar standards are never merged. Standards govern scoring reports. The six-node fixture includes a New York standard, its Common Core alignment and four prerequisites. There is no Studio dependency or inferred component mastery.
- Each response is scored once per submission key. For standards progress, group by assignment, learner and family before date filtering. An assignment may contain two variants in one family. Their first response counts once, all submitted answers remain visible, and each revision has its own attempt number.
- For assignment scores, count the first submitted answer to each assigned question. Students see their own first answers and completion counts. The release policy controls visibility of marks and teacher messages. The roster score divides correct first answers by total questions on completed, active assignments. Unfinished and cancelled work is excluded.
- ShortAnswer is limited to exact numeric responses represented as text. Single and multiple selection use lists of option IDs. Matching uses a map from target IDs to answer IDs. No multipart interaction, free text scoring or expression evaluation is included.

## School edition

- A school can install a reference graph without installing questions. `learning_component` and `component_support` store versioned Learning Commons metadata. Only explicit question tags feed component reports. The unaligned compatibility marker never counts as a standard.
- An authored revision has a private source, a family and a question identifier. A quiz revision freezes an ordered set of revisions. An assignment applies timing, scoring and recipients separately. A teacher can also assign individual revisions directly.
- Student registrations hold per-learner access controls. Drafts and tab events stay separate from submitted work. `response_review` retains a history of mark corrections and fixed messages. `reviewed_answer` projects the latest effective mark without altering the original response.
- A personal session can be restricted to a class or one LMS assignment. Delegated credentials inherit active staff membership. Audit events identify the actor and agent, including rejected authenticated attempts. See [school administration](school.md).
