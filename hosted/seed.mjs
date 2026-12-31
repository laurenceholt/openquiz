import school from "../examples/school.json" with { type: "json" };
import bank from "../examples/bank.json" with { type: "json" };
import graph from "../examples/standards.json" with { type: "json" };
import { fixture } from "../demo/room.mjs";
import { randomUUID } from "node:crypto";
import { digest, secret, insertRows } from "./db.mjs";

// One transaction provisions an independent, fictional school on first use.
// No password or scoring key is ever sent with this directory of demo profiles.
export async function provision(db, owner) {
  const now = Date.now();
  const until = new Date(now + 90 * 86400000);
  const {
    accounts,
    state: { sections, tasks, answers },
  } = fixture(school, bank, now);
  const org = randomUUID();
  const ids = new Map();
  function id(name) {
    if (!ids.has(name)) ids.set(name, randomUUID());
    return ids.get(name);
  }
  const credential = (p) => id("credential/" + p);
  const hash = (value) => "\\x" + digest(value).toString("hex");
  await db.query("INSERT INTO organization(id,name) VALUES($1,$2)", [org, school.name]);
  await db.query("INSERT INTO demo_school(school_id,owner_digest,expires_at) VALUES($1,$2,$3)", [
    org,
    digest(owner),
    until,
  ]);
  await insertRows(
    db,
    "person",
    accounts.map((p) => ({ id: id(p.id), school_id: org, role: p.role, display_name: p.name })),
  );
  await insertRows(
    db,
    "credential",
    accounts.map((p) => ({
      id: credential(p.id),
      school_id: org,
      person_id: id(p.id),
      digest: hash(secret()),
      expires_at: until,
    })),
  );
  await insertRows(
    db,
    "demo_profile",
    accounts.map((p, position) => ({
      school_id: org,
      person_id: id(p.id),
      credential_id: credential(p.id),
      position,
    })),
  );
  await insertRows(
    db,
    "course_section",
    sections.map((c) => ({ id: id(c.id), school_id: org, title: c.title, subject: c.subject })),
  );
  await insertRows(
    db,
    "organization_person_role",
    sections.flatMap((c) =>
      ["student", "teacher"].flatMap((role) =>
        c[role + "s"].map((p) => ({ school_id: org, class_id: id(c.id), person_id: id(p), role })),
      ),
    ),
  );
  await insertRows(
    db,
    "assessment_item",
    bank.map((q) => ({
      id: id(q.id),
      school_id: org,
      family_id: q.id,
      subject: "Mathematics",
      grade: q.grade,
      item_type: q.itemType,
      stem: q.stem,
      config: q.config,
      rubric: q.rubric,
      rights: "Open Quiz original, 0BSD",
      published: true,
    })),
  );
  const alignment = (q) => ({ release: graph.release, standard_id: q.standard });
  await insertRows(
    db,
    "competency_def_association",
    bank.map((q) => ({
      school_id: org,
      item_id: id(q.id),
      ...alignment(q),
      primary_alignment: true,
      source_label: graph.standards[q.standard].code,
      review_status: "demo",
    })),
  );
  const form = (t) => ({ school_id: org, class_id: id(t.classId) });
  await insertRows(
    db,
    "assessment_form",
    tasks.map((t) => ({
      ...form(t),
      id: id(t.id),
      title: t.title,
      created_at: t.createdAt,
      due_at: t.dueAt,
      credential_id: credential(t.teacherId),
      request_key: t.id,
      request_hash: hash(t.id),
    })),
  );
  await insertRows(
    db,
    "assessment_registration",
    tasks.flatMap((t) =>
      t.learnerIds.map((p) => ({ ...form(t), assignment_id: id(t.id), learner_id: id(p) })),
    ),
  );
  await insertRows(
    db,
    "assessment_form_section_item",
    tasks.flatMap((t) =>
      t.itemIds.map((q, i) => ({
        ...form(t),
        assignment_id: id(t.id),
        item_id: id(q),
        sequence_number: i + 1,
        ...alignment(bank.find((x) => x.id === q)),
      })),
    ),
  );
  const sessions = new Map();
  for (const a of answers) {
    const sid = id(a.assignmentId + "/" + a.learnerId);
    sessions.set(sid, {
      id: sid,
      assignment_id: id(a.assignmentId),
      learner_id: id(a.learnerId),
      started_at: a.submittedAt,
    });
  }
  await insertRows(db, "assessment_participant_session", [...sessions.values()]);
  await insertRows(
    db,
    "assessment_item_response",
    answers.map((a) => ({
      participant_session_id: id(a.assignmentId + "/" + a.learnerId),
      assignment_id: id(a.assignmentId),
      learner_id: id(a.learnerId),
      item_id: id(a.itemId),
      submission_id: randomUUID(),
      raw_answer: a.answer,
      score_value: Number(a.correct),
      attempt_number: 1,
      submitted_at: a.submittedAt,
    })),
  );
  return org;
}
