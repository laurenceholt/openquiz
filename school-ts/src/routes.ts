import { type Context, teaching } from "./core.ts";
import * as access_routes from "./access_routes.ts";
import * as assignments from "./assignments.ts";
import * as authoring from "./authoring.ts";
import * as bank from "./bank.ts";
import * as caseRoutes from "./case.ts";
import * as classroom from "./classroom.ts";
import * as directory from "./directory.ts";
import * as local_identity from "./local_identity.ts";
import * as practice from "./practice.ts";
import * as reports from "./reports.ts";
import { accommodations, restarts } from "./accommodations.ts";
import { correctQuestion } from "./corrections.ts";
import { printing } from "./printing.ts";
import { onboarding } from "./onboarding.ts";
// The server has already checked this class belongs to the caller's school.
const results = async (c: Context) =>
  c.a.role === "admin" ? c.a : teaching(c.a);
export const routes: Record<string, (c: Context) => Promise<any>> = {
  ...onboarding,
  ...printing,
  restart_quiz: restarts,
  restart_history: restarts,
  add_recipient: accommodations,
  remove_recipient: accommodations,
  get_delivery: accommodations,
  get_accommodations: accommodations,
  set_accommodations: accommodations,
  preview_correction: correctQuestion,
  correct_question: correctQuestion,
  identity: async (c) => access_routes.identity(c.a),
  classes: async (c) => access_routes.classes(c.a, c.p.cursor, c.p.limit),
  teachers: async (c) =>
    access_routes.teachers(c.a, c.p.classId, c.p.cursor, c.p.limit),
  add_teacher: async (c) =>
    access_routes.add_teacher(c.p.classId, c.p.teacherId, c.a),
  remove_teacher: async (c) =>
    access_routes.remove_teacher(c.p.classId, c.p.teacherId, c.a),
  approve_agent: async (c) => access_routes.approve_agent(c.cmd, c.a),
  connections: async (c) =>
    access_routes.connections(c.a, c.p.cursor, c.p.limit),
  disconnect: async (c) => access_routes.disconnect(c.p.agentId, c.a),
  learners: async (c) =>
    access_routes.learners(
      c.p.classId,
      await teaching(c.a),
      c.p.cursor,
      c.p.limit,
    ),
  activity: async (c) =>
    access_routes.activity(
      c.p.classId,
      await teaching(c.a),
      c.p.cursor,
      c.p.limit,
    ),
  assignments: async (c) =>
    assignments.assignments(
      c.p.classId,
      await results(c),
      c.p.learnerId,
      c.p.cursor,
      c.p.limit,
    ),
  get_assignment: async (c) =>
    assignments.get_assignment(c.p.classId, c.p.assignmentId, await results(c)),
  follow_up: async (c) =>
    assignments.follow_up(
      c.p.classId,
      c.p.assignmentId,
      c.p.learnerId,
      await teaching(c.a),
    ),
  assign: async (c) =>
    assignments.assign(
      c.p.classId,
      c.cmd,
      await teaching(c.a),
      c,
      c.req.headers.get("Idempotency-Key")!,
    ),
  edit_assignment: async (c) =>
    assignments.edit_assignment(
      c.p.classId,
      c.p.assignmentId,
      c.cmd,
      await teaching(c.a),
    ),
  learning_components: async (c) =>
    authoring.learning_components(
      await teaching(c.a),
      c.p.release,
      c.p.standardId,
      c.p.q,
      c.p.cursor,
      c.p.limit,
    ),
  create_passage: async (c) =>
    authoring.create_passage(
      await teaching(c.a),
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  get_passage: async (c) =>
    authoring.get_passage(await teaching(c.a), c.p.passageId),
  preview_question: async (c) =>
    authoring.preview_question(await teaching(c.a), c.cmd),
  question_revision: async (c) =>
    authoring.question_revision(await teaching(c.a), c.p.itemId),
  create_question: async (c) =>
    authoring.create_question(
      await teaching(c.a),
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  revise_question: async (c) =>
    authoring.revise_question(
      await teaching(c.a),
      c.p.itemId,
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  duplicate_question: async (c) =>
    authoring.duplicate_question(
      await teaching(c.a),
      c.p.itemId,
      c.req.headers.get("Idempotency-Key")!,
    ),
  collections: async (c) =>
    authoring.collections(await teaching(c.a), c.p.cursor, c.p.limit),
  get_collection: async (c) =>
    authoring.get_collection(await teaching(c.a), c.p.collectionId),
  create_collection: async (c) =>
    authoring.create_collection(
      await teaching(c.a),
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  update_collection: async (c) =>
    authoring.update_collection(
      await teaching(c.a),
      c.p.collectionId,
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  quizzes: async (c) =>
    authoring.quizzes(await teaching(c.a), c.p.cursor, c.p.limit),
  get_quiz: async (c) =>
    authoring.get_quiz(await teaching(c.a), c.p.quizId, c.p.version),
  create_quiz: async (c) =>
    authoring.create_quiz(
      await teaching(c.a),
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  revise_quiz: async (c) =>
    authoring.revise_quiz(
      await teaching(c.a),
      c.p.quizId,
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  export_question_qti: async (c) =>
    authoring.export_question_qti(await teaching(c.a), c.p.itemId),
  import_question_qti: async (c) =>
    authoring.import_question_qti(
      await teaching(c.a),
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  import_collection: async (c) =>
    authoring.import_collection(
      await teaching(c.a),
      c.cmd,
      c.req.headers.get("Idempotency-Key")!,
    ),
  export_collection: async (c) =>
    authoring.export_collection(await teaching(c.a), c.p.collectionId),
  standards: async (c) =>
    bank.standards(
      await teaching(c.a),
      c.p.subject,
      c.p.jurisdiction,
      c.p.code,
      c.p.release,
      c.p.cursor,
      c.p.limit,
    ),
  standard: async (c) =>
    bank.standard(c.p.standardId, c.p.release, await teaching(c.a)),
  item_bank: async (c) =>
    bank.item_bank(
      await teaching(c.a),
      c.p.subject,
      c.p.state,
      c.p.grade,
      c.p.itemType,
      c.p.standard,
      c.p.standardId,
      c.p.release,
      c.p.familyId,
      c.p.variant,
      c.p.source,
      c.p.q,
      c.p.componentId,
      c.p.collectionId,
      c.p.includePrior,
      c.p.cursor,
      c.p.limit,
    ),
  inspect_item: async (c) => bank.inspect_item(c.p.itemId, await teaching(c.a)),
  catalog: async (c) =>
    bank.catalog(
      await teaching(c.a),
      c.p.state,
      c.p.grade,
      c.p.standard,
      c.p.itemType,
    ),
  preview_item: async (c) => bank.preview_item(await teaching(c.a), c.p.itemId),
  import_case: async (c) =>
    caseRoutes.import_case(c.a, c.cmd, c.req.headers.get("Idempotency-Key")!),
  case_crosswalk: async (c) =>
    caseRoutes.case_crosswalk(
      c.a,
      c.p.release,
      c.p.standardId,
      c.p.documentIdentifier,
      c.p.itemIdentifier,
      c.p.cursor,
      c.p.limit,
    ),
  response_grid: async (c) =>
    classroom.response_grid(c.p.classId, c.p.assignmentId, await results(c)),
  adjust_delivery: async (c) =>
    classroom.adjust_delivery(
      c.p.classId,
      c.p.assignmentId,
      c.p.learnerId,
      c.cmd,
      await teaching(c.a),
    ),
  release_scores: async (c) =>
    classroom.release_scores(
      c.p.classId,
      c.p.assignmentId,
      await teaching(c.a),
    ),
  review_response: async (c) =>
    classroom.review_response(
      c.p.classId,
      c.p.assignmentId,
      c.p.responseId,
      c.cmd,
      await teaching(c.a),
    ),
  component_evidence: async (c) =>
    classroom.component_evidence(
      c.p.classId,
      await teaching(c.a),
      c.p.learnerId,
      c.p.componentId,
      c.p.assignmentId,
    ),
  school_profile: async (c) => directory.school_profile(c.a),
  update_school: async (c) => directory.update_school(c.a, c.cmd),
  list_people: async (c) =>
    directory.list_people(
      c.a,
      c.p.role,
      c.p.active,
      c.p.externalId,
      c.p.googleId,
      c.p.cursor,
      c.p.limit,
    ),
  create_person: async (c) => directory.create_person(c.a, c.cmd),
  update_person: async (c) => directory.update_person(c.a, c.p.personId, c.cmd),
  directory_classes: async (c) =>
    directory.directory_classes(
      c.a,
      c.p.externalId,
      c.p.googleId,
      c.p.cursor,
      c.p.limit,
    ),
  create_class: async (c) => directory.create_class(c.a, c.cmd),
  update_class: async (c) => directory.update_class(c.a, c.p.classId, c.cmd),
  class_roster: async (c) =>
    directory.class_roster(c.a, c.p.classId, c.p.cursor, c.p.limit),
  enroll_learner: async (c) =>
    directory.enroll_learner(c.a, c.p.classId, c.p.learnerId),
  withdraw_learner: async (c) =>
    directory.withdraw_learner(c.a, c.p.classId, c.p.learnerId),
  admin_activity: async (c) =>
    directory.admin_activity(
      c.a,
      c.p.personId,
      c.p.role,
      c.p.delegated,
      c.p.agentName,
      c.p.action,
      c.p.classId,
      c.p.requestId,
      c.p.outcome,
      c.p.start,
      c.p.until,
      c.p.cursor,
      c.p.limit,
    ),
  staff_login: async (c) => local_identity.staff_login(c, c.cmd),
  change_password: async (c) => local_identity.change_password(c, c.cmd),
  learner_login: async (c) => local_identity.learner_login(c, c.cmd),
  logout: async (c) => local_identity.logout(c.a),
  reset_staff: async (c) =>
    local_identity.reset_staff(c.a, c.p.personId, c.cmd),
  activate_staff: async (c) => local_identity.activate_staff(c, c.cmd),
  issue_card: async (c) =>
    local_identity.issue_card(c.a, c.p.classId, c.p.learnerId, c.cmd),
  finish_practice: practice.finish_practice,
  start_practice: async (c) =>
    practice.start_practice(c.p.classId, c.p.assignmentId, c.a),
  save_draft: async (c) =>
    practice.save_draft(c.p.classId, c.p.assignmentId, c.p.itemId, c.cmd, c.a),
  session_signal: async (c) =>
    practice.session_signal(c.p.classId, c.p.assignmentId, c.cmd, c.a),
  practice_list: async (c) =>
    practice.practice_list(c.p.classId, c.a, c.p.cursor, c.p.limit),
  practice: async (c) => practice.practice(c.p.classId, c.p.assignmentId, c.a),
  respond: async (c) =>
    practice.respond(c.p.classId, c.p.assignmentId, c.cmd, c.a, c),
  class_progress: async (c) =>
    reports.class_progress(
      await results(c),
      await reports.filters(
        c.p.classId,
        c.a,
        c.p.assignmentId,
        c.p.standardId,
        c.p.start,
        c.p.until,
        c.p.cursor,
        c.p.limit,
      ),
    ),
  learner_progress: async (c) =>
    reports.learner_progress(
      await results(c),
      await reports.filters(
        c.p.classId,
        c.a,
        c.p.assignmentId,
        c.p.standardId,
        c.p.start,
        c.p.until,
        c.p.cursor,
        c.p.limit,
      ),
      c.p.learnerId,
    ),
  attempts: async (c) =>
    reports.attempts(
      await results(c),
      await reports.filters(
        c.p.classId,
        c.a,
        c.p.assignmentId,
        c.p.standardId,
        c.p.start,
        c.p.until,
        c.p.cursor,
        c.p.limit,
      ),
      c.p.learnerId,
    ),
};
