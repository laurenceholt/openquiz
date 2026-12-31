import { fail, isObject } from "./core.ts";
import { interactions } from "./activity.ts";
import contract from "../../docs/openapi.json" with { type: "json" };

const actionCodes = [
  ...Object.values(contract.paths).flatMap((route) =>
    Object.values(route).map((spec) => spec.operationId),
  ),
  ...interactions.map((action) => "ui." + action),
  "agent_events",
  "return_activity",
  "user_events",
  "record_interactions",
  "search_external_bank",
  "preview_external_item",
  "grid_events",
  "card_sign_in",
  "staff_sign_in",
];

// Restricted grants get neither stored strings nor arbitrary JSON. Review
// each operation before allowing it, and its projected result before commit.
const permitted = new Set([
  "prepare_records",
  "request_cards",
  "request_invitations",
  "identity",
  "classes",
  "learners",
  "teachers",
  "list_people",
  "class_roster",
  "directory_classes",
  "archived_classes",
  "set_class_archive",
  "enroll_learner",
  "withdraw_learner",
  "add_teacher",
  "remove_teacher",
  "class_progress",
  "learner_progress",
  "component_evidence",
  "attempts",
  "response_grid",
  "assignments",
  "get_assignment",
  "assign",
  "edit_assignment",
  "follow_up",
  "restart_quiz",
  "add_recipient",
  "remove_recipient",
  "adjust_delivery",
  "release_scores",
  "review_response",
  "quizzes",
  "get_quiz",
  "create_quiz",
  "revise_quiz",
  "item_bank",
  "catalog",
  "search_external_bank",
  "standards",
  "standard",
  "learning_components",
  "user_events",
  "agent_events",
  "return_activity",
  "admin_activity",
  "activity",
]);
export function requireSafeOperation(op: string, url: URL) {
  if (!permitted.has(op)) fail(403);
  // Do not allow name or external ID guesses as a roster lookup channel.
  for (const key of url.searchParams.keys())
    if (/^(externalId|googleId|agentName|q|search|name|email)$/i.test(key))
      fail(403);
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const ids = new Set(
  "id schoolId classId learnerId personId itemId assignmentId responseId teacherId credentialId familyId revisionId quizId quizRevisionId followUpFor targetId standardId componentId requestId resourceId".split(
    " ",
  ),
);
const counts = new Set(
  "matchedCount returnsObserved awayMs editMs submitMs learnerCount distinctFamilies firstAttempts firstCorrect attempts correct points maxPoints pointsEarned pointsPossible averagePercent waitingForTeacher attemptNumber itemCount answeredCount correctCount blockedPastes departures timeLimitMinutes maxAttempts version outcome scoresReleased paused active originalCorrect delegated wholeClass autoEnroll assigned runNumber withdrawn unalignedAnswers".split(
    " ",
  ),
);
const times = new Set(
  "archivedAt expiresAt dueAt opensAt closesAt createdAt lastAttemptAt submittedAt startedAt occurredAt clientAt".split(
    " ",
  ),
);
const enums: Record<string, readonly string[]> = {
  action: actionCodes,
  editKind: ["selection", "entry"],
  role: ["student", "teacher", "admin"],
  mode: ["practice", "assessment"],
  status: ["active", "cancelled"],
  itemType: [
    "ShortAnswer",
    "MultipleChoice",
    "MultipleResponse",
    "Matching",
    "WrittenResponse",
  ],
  answerRelease: ["question", "complete", "closed", "never"],
  scoreRelease: ["complete", "manual", "immediate"],
  source: ["browser", "server"],
  signalKind: ["hidden", "returned", "paste_blocked", "fullscreen_exit"],
};
const lists = new Set(
  "data rows items links alignments learners standards teachers students".split(
    " ",
  ),
);
function project(value: any): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  if (!isObject(value)) return clean;
  // A default-setting event can link a learner to a sensitive change, even
  // though the audit log never stores the actual settings.
  const privateEvent = [
    "get_accommodations",
    "set_accommodations",
    "get_delivery",
  ].includes(value.action);
  for (const [key, v] of Object.entries(value)) {
    if (privateEvent && (key === "action" || key === "resourceId")) continue;
    if (ids.has(key) && typeof v === "string" && uuid.test(v)) clean[key] = v;
    if (key === "id" && Number.isSafeInteger(v)) clean[key] = v;
    if (counts.has(key) && (typeof v === "boolean" || Number.isFinite(v)))
      clean[key] = v;
    if (
      times.has(key) &&
      (v instanceof Date ||
        (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v))) &&
      Number.isFinite(Date.parse(String(v)))
    )
      clean[key] = new Date(v).toISOString();
    if (
      Object.hasOwn(enums, key) &&
      typeof v === "string" &&
      enums[key].includes(v)
    )
      clean[key] = v;
    if (
      [
        "itemIds",
        "learnerIds",
        "endedLearnerIds",
        "componentIds",
        "standardIds",
        "teacherIds",
      ].includes(key) &&
      Array.isArray(v)
    )
      clean[key] = v.filter((id) => typeof id === "string" && uuid.test(id));
    if (lists.has(key) && Array.isArray(v)) clean[key] = v.map(project);
    if (key === "answers" && isObject(v))
      clean[key] = Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([id]) => uuid.test(id))
          .map(([id, entry]) => [id, project(entry)]),
      );
    if (key === "nextCursor") {
      // Only server-issued numeric and UUID pagination components.
      clean[key] =
        typeof v === "string" &&
        v.split("/").every((part) => uuid.test(part) || /^\d{1,24}$/.test(part))
          ? v
          : null;
      if (v && !clean[key]) clean.hasMore = true;
    }
  }
  // Avoid name ordering from the teacher grid.
  if (Array.isArray(clean.rows))
    clean.rows.sort((a, b) =>
      String(a.learnerId).localeCompare(String(b.learnerId)),
    );
  return clean;
}
export function idsOnly(op: string, value: any) {
  if (!permitted.has(op) || value instanceof Response) fail(403);
  if (value === undefined || value === null) return value;
  if (
    op === "request_cards" &&
    typeof value.link === "string" &&
    value.link.startsWith("/#cards=") &&
    uuid.test(value.link.slice(8))
  )
    return { count: Number(value.count), link: value.link };
  if (
    op === "prepare_records" &&
    uuid.test(value.targetId) &&
    ["delete_student", "export_student", "delete_class_work"].includes(
      value.action,
    )
  )
    return {
      targetId: value.targetId,
      action: value.action,
      link: "/#records=" + value.action + "/" + value.targetId,
    };
  if (op === "request_invitations")
    return { count: Number(value.count), link: "/#staff-invitations" };
  const result = project(value);
  if (op === "identity") {
    result.agentName = "Delegated agent";
    result.idsOnly = true;
    result.allowedOperations = [...permitted];
  }
  return result;
}
