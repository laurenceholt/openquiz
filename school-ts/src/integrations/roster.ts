import { withdraw_learner } from "../directory.ts";
import { randomUUID } from "node:crypto";
import { type Context, digest, fail } from "../core.ts";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";

type Entries = Map<string, [string, string]>;
type Roster = {
  source: string | null;
  skipped?: string[];
  people: Entries;
  classes: Entries;
  members: [string, string][];
};
type Kind = "person" | "class";
type Column = "external_id" | "google_id";
type Review = {
  kind: Kind;
  sourceId: string;
  label: string;
  role: string;
  repeatedInFile: boolean;
  candidates: {
    id: string;
    label: string;
    externalId: string | null;
    googleId: string | null;
    canLink: boolean;
  }[];
};
const invalid = (msg: string): never => fail(422, msg);
const normalize = (s: string) =>
  s
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ς/g, "σ")
    .replace(/\s+/g, " ");
const byId = (a: string[], b: string[]) =>
  a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;

function readRows(
  text: string,
  file: string,
  fields: string,
  skipped: string[],
) {
  const simple = file === "list";
  let records: { record: string[]; info: { lines: number } }[];
  try {
    records = parse(text, {
      bom: true,
      skip_empty_lines: true,
      info: true,
      relax_column_count: true,
      to: 10002,
      skip_records_with_error: true,
      on_skip: (e) => {
        skipped.push(file + ".csv line " + e?.lines + ": malformed CSV");
        return undefined;
      },
    }) as unknown as typeof records;
  } catch {
    return invalid("Malformed " + file + ".csv");
  }
  const headers = (records.shift()?.record || []).map((h) =>
    simple ? h.trim().toLowerCase() : h.trim(),
  );
  const required = fields.split(" ");
  if (
    !required.every((k) => headers.includes(k)) ||
    new Set(headers).size !== headers.length
  )
    invalid("Check the columns of " + file + ".csv");
  if (records.length > 10000) invalid("Too many rows in " + file + ".csv");
  const seen = new Set<string>();
  const rows: { r: Record<string, string>; loc: string }[] = [];
  for (const { record, info } of records) {
    const loc = file + ".csv line " + info.lines;
    const r = Object.fromEntries(
      headers.map((k, i) => [k, record[i]?.trim() ?? ""]),
    );
    const problem =
      record.length !== headers.length &&
      !(
        simple &&
        headers.at(-1) === "id" &&
        record.length === headers.length - 1
      )
        ? "column count"
        : record.some((v) => v.includes("\0")) ||
            required.some((k) => !r[k] || r[k].length > 180)
          ? "missing or oversized field"
          : Object.keys(r).some(
                (k) =>
                  /^(.*sourcedid|id)$/i.test(k) &&
                  (/\s/.test(r[k]) || r[k].length > 128),
              )
            ? "invalid ID"
            : r.status && r.status.toLowerCase() !== "active"
              ? "inactive or unsupported status"
              : r.password
                ? "credentials are not imported"
                : (r.beginDate &&
                      r.beginDate > new Date().toISOString().slice(0, 10)) ||
                    (r.endDate &&
                      r.endDate < new Date().toISOString().slice(0, 10))
                  ? "outside enrollment dates"
                  : !simple && seen.has(r.sourcedId)
                    ? "repeated ID"
                    : "";
    if (problem) {
      skipped.push(loc + ": " + problem);
      continue;
    }
    seen.add(r.sourcedId);
    rows.push({ r, loc });
  }
  return rows;
}

export function oneRoster(cmd: any): Roster {
  const skipped: string[] = [];
  const names = new Map<string, string>(),
    people: Entries = new Map(),
    classes: Entries = new Map(),
    members: Roster["members"] = [];
  const seen = new Set<string>();
  const rows = (file: string, fields: string) =>
    readRows(cmd[file + "Csv"], file, fields, skipped);
  const source = cmd.schoolSourcedId;
  if (cmd.listCsv) {
    if (
      cmd.usersCsv ||
      cmd.rolesCsv ||
      cmd.classesCsv ||
      cmd.enrollmentsCsv ||
      source
    )
      invalid("Supply the list on its own.");
    const key = (kind: string, s: string) =>
      "list-" + kind + "-" + digest(normalize(s)).toString("hex").slice(0, 32);
    for (const { r, loc } of rows("list", "name class")) {
      const cid = key("section", r.class);
      const pid = r.id || key("student", r.name + "\0" + cid);
      if (
        (people.has(pid) && people.get(pid)![0] !== r.name) ||
        seen.has(pid + "\0" + cid)
      ) {
        skipped.push(
          loc + ": duplicate or conflicting student. Use a distinct ID.",
        );
        continue;
      }
      seen.add(pid + "\0" + cid);
      people.set(pid, [r.name, "student"]);
      classes.set(cid, [r.class, "General"]);
      members.push([pid, cid]);
    }
    if (!members.length)
      invalid(skipped.join("; ").slice(0, 500) || "No usable students.");
    return { source: "", people, classes, members, skipped };
  }
  if (
    !source ||
    !cmd.usersCsv ||
    !cmd.rolesCsv ||
    !cmd.classesCsv ||
    !cmd.enrollmentsCsv
  )
    invalid("Supply the school ID and four OneRoster CSV files.");
  for (const { r, loc } of rows(
    "users",
    "sourcedId givenName familyName enabledUser",
  )) {
    const label = r.givenName + " " + r.familyName;
    if (label.length > 180 || r.enabledUser.toLowerCase() !== "true")
      skipped.push(loc + ": disabled user or long name");
    else names.set(r.sourcedId, label);
  }
  for (const { r, loc } of rows(
    "roles",
    "sourcedId userSourcedId orgSourcedId role",
  )) {
    if (!["student", "teacher"].includes(r.role))
      skipped.push(loc + ": unsupported role " + r.role);
    else if (
      r.orgSourcedId !== source ||
      !names.has(r.userSourcedId) ||
      people.has(r.userSourcedId)
    )
      skipped.push(loc + ": other school, unknown user or duplicate role");
    else people.set(r.userSourcedId, [names.get(r.userSourcedId)!, r.role]);
  }
  for (const { r, loc } of rows("classes", "sourcedId title schoolSourcedId")) {
    const subject = r.subjects || "General";
    if (r.schoolSourcedId !== source || subject.length > 180)
      skipped.push(loc + ": other school or long subject");
    else classes.set(r.sourcedId, [r.title, subject]);
  }
  for (const { r, loc } of rows(
    "enrollments",
    "sourcedId userSourcedId classSourcedId schoolSourcedId role",
  )) {
    const k = r.userSourcedId + "\0" + r.classSourcedId;
    if (
      r.schoolSourcedId !== source ||
      !classes.has(r.classSourcedId) ||
      people.get(r.userSourcedId)?.[1] !== r.role ||
      seen.has(k)
    ) {
      skipped.push(loc + ": missing, conflicting or duplicate enrollment");
      continue;
    }
    seen.add(k);
    members.push([r.userSourcedId, r.classSourcedId]);
  }
  if (!people.size || !classes.size)
    invalid(skipped.join("; ").slice(0, 500) || "No usable school roster.");
  return { source, people, classes, members, skipped };
}

export function classroom(cmd: any): Roster {
  if (cmd.students.nextPageToken || cmd.teachers.nextPageToken)
    invalid("Include all roster pages before import.");
  const course = cmd.course;
  const title = [course.name.trim(), course.section?.trim()]
    .filter(Boolean)
    .join(" · ");
  if (!title || title.length > 180 || course.courseState !== "ACTIVE")
    invalid("Check the active course and its title.");
  const people: Entries = new Map();
  for (const role of ["student", "teacher"]) {
    for (const m of cmd[role + "s"][role + "s"]) {
      if (
        m.courseId !== course.id ||
        m.userId !== m.profile.id ||
        m.userId === "me" ||
        people.has(m.userId)
      )
        invalid("Check course IDs, profile IDs and duplicate roster entries.");
      const n = m.profile.name;
      const label = (
        n.fullName || [n.givenName, n.familyName].filter(Boolean).join(" ")
      ).trim();
      if (!label || label.length > 180)
        invalid("Each Google profile needs a name of 1–180 characters.");
      people.set(m.userId, [label, role]);
    }
  }
  return {
    source: null,
    people,
    classes: new Map([[course.id, [title, "General"]]]),
    members: [...people.keys()].map((key) => [key, course.id]),
  };
}

function match(kind: Kind, incoming: Entries, existing: any[], column: Column) {
  const ids = new Map<string, string>(),
    review: Review[] = [],
    counts = new Map<string, number>();
  const labels = new Map<string, any[]>(),
    source = new Map<string, any>();
  for (const row of existing) {
    if (row[column] != null) source.set(row[column], row);
    const label = normalize(row.label);
    if (!labels.has(label)) labels.set(label, []);
    labels.get(label)!.push(row);
  }
  for (const [label] of incoming.values()) {
    const k = normalize(label);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const sourceId of [...incoming.keys()].sort()) {
    const [label, detail] = incoming.get(sourceId)!,
      role = kind === "person" ? detail : "class",
      key = normalize(label);
    const old = source.get(sourceId),
      same = labels.get(key) ?? [],
      repeatedInFile = counts.get(key)! > 1;
    if (old) {
      if (old.role !== role && column === "external_id")
        invalid("A roster file cannot change an account's role.");
      if (
        !old.active ||
        ((column !== "external_id" || kind !== "person") &&
          normalize(old.label) !== key) ||
        old.role !== role ||
        (kind === "class" && column === "external_id" && old.subject !== detail)
      )
        fail(
          409,
          "Existing record differs or is inactive. Review the directory before retrying.",
        );
      ids.set(sourceId, old.id);
    } else if (same.length || repeatedInFile) {
      if (same.length > 50)
        fail(409, "Too many similar records. Reconcile the directory first.");
      review.push({
        kind,
        sourceId,
        label,
        role,
        repeatedInFile,
        candidates: same.map((row) => ({
          id: row.id,
          label: row.label,
          externalId: row.external_id,
          googleId: row.google_id,
          canLink: row.active && row.role === role && row[column] == null,
        })),
      });
    }
  }
  const possible = [
    ...ids.values(),
    ...review.flatMap((q) =>
      q.candidates.filter((c) => c.canLink).map((c) => c.id),
    ),
  ];
  return {
    ids,
    review,
    possible,
    duplicates: [...counts.values()].filter((n) => n > 1).length,
  };
}

function reconcile(
  c: Context,
  issues: Review[],
  people: Map<string, string>,
  classes: Map<string, string>,
) {
  const decisions: any[] = c.cmd.decisions ?? [];
  if (!c.cmd.apply) {
    if (decisions.length)
      invalid("Send decisions only with the final apply request.");
    return;
  }
  if (issues.length) c.a.require("admin", true);
  const choices = new Map(
    decisions.map((d) => [d.kind + "\0" + d.sourceId, d]),
  );
  if (choices.size !== decisions.length || decisions.length !== issues.length)
    fail(409, "Review every ambiguous record once before applying.");
  const occupied = new Set([...people.values(), ...classes.values()]);
  for (const issue of issues) {
    const d = choices.get(issue.kind + "\0" + issue.sourceId);
    if (!d) fail(409, "Review every ambiguous record once before applying.");
    if ((d.action === "link") !== (d.existingId != null))
      invalid("Only links need an existing ID.");
    if (d.action === "link") {
      if (
        occupied.has(d.existingId) ||
        !issue.candidates.some((row) => row.id === d.existingId && row.canLink)
      )
        fail(409, "That record is unavailable for this link.");
      occupied.add(d.existingId);
      (issue.kind === "person" ? people : classes).set(
        issue.sourceId,
        d.existingId,
      );
    }
  }
}

async function write(
  c: Context,
  column: Column,
  roster: Roster,
  pids: Map<string, string>,
  cids: Map<string, string>,
) {
  const { db, a } = c;
  // Every identifier in the SQL below is selected by the server.
  for (const [table, label, detail, records, ids] of [
    ["person", "display_name", "role", roster.people, pids],
    ["course_section", "title", "subject", roster.classes, cids],
  ] as const) {
    const create: string[][] = [],
      links: string[][] = [];
    for (const [src, [name, value]] of records) {
      if (!ids.has(src)) {
        ids.set(src, randomUUID());
        create.push([ids.get(src)!, src, name, value]);
      } else links.push([ids.get(src)!, src, value]);
    }
    if (create.length)
      await db.execute(
        `INSERT INTO ${table}(school_id,id,${column},${label},${detail})
        SELECT $1,(v->>0)::uuid,v->>1,v->>2,v->>3 FROM jsonb_array_elements($2::jsonb) v`,
        a.school,
        JSON.stringify(create),
      );
    if (links.length) {
      const subject =
        table === "course_section" && column === "external_id"
          ? ",subject=v->>2"
          : "";
      await db.execute(
        `UPDATE ${table} SET ${column}=v->>1${subject} FROM jsonb_array_elements($2::jsonb) v
          WHERE school_id=$1 AND id=(v->>0)::uuid AND ${column} IS NULL`,
        a.school,
        JSON.stringify(links),
      );
    }
  }
  await db.execute(
    `INSERT INTO organization_person_role(school_id,class_id,person_id,role)
    SELECT $1,(v->>0)::uuid,(v->>1)::uuid,v->>2 FROM jsonb_array_elements($2::jsonb) v
    ON CONFLICT(class_id,person_id) DO NOTHING`,
    a.school,
    JSON.stringify(
      roster.members.map(([p, k]) => [
        cids.get(k),
        pids.get(p),
        roster.people.get(p)![1],
      ]),
    ),
  );
}

export async function roster(c: Context) {
  const { a, db, cmd } = c;
  a.require("admin");
  const rows =
    c.op === "import_google_classroom" ? classroom(cmd) : oneRoster(cmd);
  const { source, people, classes, members } = rows;
  const column = source === null ? "google_id" : "external_id";
  const bound = await db.fetchval(
    "SELECT roster_source_id FROM organization WHERE id=$1 FOR UPDATE",
    a.school,
  );
  if (source && bound !== null && bound !== source)
    fail(409, "This school uses a different roster source ID.");
  const directory = await db.fetch(
    `SELECT id,display_name AS label,role,active,external_id,google_id FROM person
      WHERE school_id=$1 AND role!='admin' ORDER BY id FOR SHARE`,
    a.school,
  );
  const p = match("person", people, directory, column);
  const k = match(
    "class",
    classes,
    await db.fetch(
      `SELECT id,title AS label,'class' AS role,true AS active,external_id,google_id,subject
      FROM course_section WHERE school_id=$1 AND archived_at IS NULL ORDER BY id FOR SHARE`,
      a.school,
    ),
    column,
  );
  const issues = p.review.concat(k.review);
  const prior = await db.fetch(
    `SELECT m.person_id,m.class_id,m.active,m.declined_move_for,c.title,c.external_id FROM organization_person_role m
      JOIN course_section c ON c.id=m.class_id WHERE m.school_id=$1 AND c.archived_at IS NULL
      AND person_id=ANY($2::uuid[]) AND (class_id=ANY($3::uuid[]) OR c.external_id IS NOT NULL)
      ORDER BY person_id,class_id FOR SHARE`,
    a.school,
    p.possible,
    k.possible,
  );
  const existing = new Map(
    prior.map((r) => [r.person_id + "/" + r.class_id, r.active]),
  );
  members.sort(byId);
  const changes: { id: string; message: string }[] = [];
  const actions = new Map<string, () => Promise<unknown>>();
  const keep = new Map<string, () => Promise<unknown>>();
  function offer(id: string, message: string, apply: () => Promise<unknown>) {
    changes.push({ id, message });
    actions.set(id, apply);
  }
  if (column === "external_id") {
    const names = new Map(directory.map((r) => [r.id, r.label]));
    const incoming = new Map<string, string[]>();
    for (const [pid, cid] of members) {
      if (!incoming.has(pid)) incoming.set(pid, []);
      incoming.get(pid)!.push(cid);
    }
    const currentClasses = new Map<string, typeof prior>();
    for (const r of prior)
      if (r.active && r.external_id) {
        if (!currentClasses.has(r.person_id))
          currentClasses.set(r.person_id, []);
        currentClasses.get(r.person_id)!.push(r);
      }
    for (const [src, id] of p.ids) {
      const [name, role] = people.get(src)!;
      if (names.get(id) !== name)
        offer("name/" + id, "Change " + names.get(id) + " to " + name, () =>
          db.execute(
            "UPDATE person SET display_name=$3 WHERE school_id=$1 AND id=$2",
            a.school,
            id,
            name,
          ),
        );
      if (role !== "student") continue;
      const next = incoming.get(src) ?? [];
      if (!next.length) continue;
      // A prior import may already have added every destination while
      // leaving the withdrawal undecided. Never infer consent from absence.
      const destinations = digest(JSON.stringify([...next].sort())).toString(
        "hex",
      );
      for (const r of currentClasses.get(id) ?? []) {
        if (
          next.includes(r.external_id) ||
          r.declined_move_for === destinations
        )
          continue;
        const move = "move/" + id + "/" + r.class_id;
        offer(
          move,
          name +
            " is listed in " +
            next.map((cid) => classes.get(cid)![0]).join(", ") +
            ". Also withdraw from " +
            r.title +
            "?",
          () => withdraw_learner(a, r.class_id, id),
        );
        keep.set(move, () =>
          db.execute(
            `UPDATE organization_person_role SET declined_move_for=$4
             WHERE school_id=$1 AND person_id=$2 AND class_id=$3 AND active`,
            a.school,
            id,
            r.class_id,
            destinations,
          ),
        );
      }
    }
  }
  const previewId = digest(
    JSON.stringify([
      a.school,
      column,
      source,
      [...people].sort(),
      [...classes].sort(),
      members,
      [...p.ids],
      [...k.ids],
      issues,
      prior,
      changes,
      rows.skipped,
    ]),
  ).toString("hex");
  if (cmd.apply && cmd.previewId !== previewId)
    fail(409, "Preview the current roster before applying.");
  const accepted: string[] = cmd.acceptedChanges ?? [];
  const declined: string[] = cmd.declinedMoves ?? [];
  if (accepted.length || declined.length) {
    a.require("admin", true);
    if (
      !cmd.apply ||
      accepted.some((id) => !actions.has(id)) ||
      declined.some((id) => !keep.has(id)) ||
      new Set([...accepted, ...declined]).size !==
        accepted.length + declined.length
    )
      invalid("Confirm changes from the current preview.");
  }
  reconcile(c, issues, p.ids, k.ids);
  const current = members.map(([person, section]) =>
    existing.get(p.ids.get(person) + "/" + k.ids.get(section)),
  );
  if (current.includes(false))
    fail(
      409,
      "An enrollment was withdrawn. Resolve it explicitly before importing.",
    );
  const summary = {
    applied: !!cmd.apply,
    changes,
    skipped: rows.skipped ?? [],
    previewId,
    newPeople: people.size - p.ids.size,
    newClasses: classes.size - k.ids.size,
    newMemberships: current.filter((v) => v == null).length,
    duplicateNameCount: p.duplicates,
    review: cmd.apply ? [] : issues,
  };
  if (cmd.apply) {
    if (source && bound === null)
      await db.execute(
        "UPDATE organization SET roster_source_id=$2 WHERE id=$1",
        a.school,
        source,
      );
    await write(c, column, rows, p.ids, k.ids);
    for (const id of accepted) await actions.get(id)!();
    for (const id of declined) await keep.get(id)!();
    a.resource = a.school;
  }
  return summary;
}

export function csv(headers: string, records: unknown[][]) {
  for (const row of records)
    for (const value of row) {
      if (
        typeof value === "string" &&
        (/^[=+@-]/.test(value.normalize("NFKC").trimStart()) ||
          /[\p{Cc}\p{Cf}]/u.test(value))
      )
        fail(409, "A title or identifier cannot be safely exported as CSV.");
    }
  return stringify([headers.split(" "), ...records], {
    quoted: true,
    quoted_empty: true,
    record_delimiter: "\r\n",
  });
}
export async function gradebook({
  a,
  db,
  cmd,
  p: { assignmentId, classId },
}: Context) {
  a.resource = assignmentId;
  const task = await db.fetchrow(
    `SELECT f.title,(f.created_at AT TIME ZONE 'UTC')::date::text AS assigned,
               (f.due_at AT TIME ZONE 'UTC')::date::text AS due,
               c.external_id AS section,o.roster_source_id AS school,
               (SELECT count(*) FROM graded_question WHERE assignment_id=f.id) AS total,
               (SELECT coalesce(sum(max_points),0) FROM graded_question WHERE assignment_id=f.id) AS possible
           FROM assessment_form f JOIN course_section c ON c.id=f.class_id
           JOIN organization o ON o.id=f.school_id
           WHERE f.school_id=$1 AND f.class_id=$2 AND f.id=$3 AND f.status='active'
           FOR SHARE OF f,c,o`,
    a.school,
    classId,
    assignmentId,
  );
  if (!task) fail(404);
  if (!task.section || !task.school)
    fail(
      409,
      "Import the associated OneRoster school and class before exporting.",
    );
  const due = task.due || cmd.fallbackDueDate;
  if (!due || due < task.assigned)
    invalid("A due date on or after the assignment date is required.");
  const lineItemsCsv = csv(
    "sourcedId status dateLastModified title description assignDate dueDate classSourcedId categorySourcedId academicSessionSourcedId resultValueMin resultValueMax schoolSourcedId",
    [
      [
        assignmentId,
        null,
        null,
        task.title,
        null,
        task.assigned,
        due,
        task.section,
        cmd.categorySourcedId,
        cmd.academicSessionSourcedId,
        0,
        task.possible,
        task.school,
      ],
    ],
  );
  const progress = await db.fetch(
    `SELECT p.external_id AS learner,d.can_score,d.ended_at,
                  coalesce(r.participant_session_id,md5(d.assignment_id::text||d.learner_id::text)::uuid) AS result_id,
                  count(r.points) AS answered,coalesce(sum(r.points),0) AS points,
                  (max(greatest(d.ended_at,r.submitted_at,v.changed,(SELECT max(changed_at) FROM question_correction WHERE assignment_id=$3))) AT TIME ZONE 'UTC')::date::text AS graded
           FROM learner_delivery d JOIN person p ON p.id=d.learner_id AND p.active
           JOIN organization_person_role m ON m.class_id=d.class_id AND m.person_id=p.id AND m.active
           LEFT JOIN assignment_mark r ON r.assignment_id=d.assignment_id
             AND r.learner_id=d.learner_id AND r.attempt_number=1
           LEFT JOIN LATERAL (
               SELECT max(created_at) AS changed FROM response_review
               WHERE response_id=r.id AND (override_value IS NOT NULL OR points IS NOT NULL)
           ) v ON true
           WHERE d.school_id=$1 AND d.class_id=$2 AND d.assignment_id=$3
           GROUP BY p.id,d.can_score,d.ended_at,d.assignment_id,d.learner_id,r.participant_session_id
           ORDER BY p.external_id,p.id`,
    a.school,
    classId,
    assignmentId,
  );
  const results: unknown[][] = [];
  for (const r of progress) {
    if (
      !task.total ||
      !r.can_score ||
      (!r.ended_at && r.answered !== task.total)
    )
      continue;
    if (!r.learner) fail(409, "A completed result has no student roster ID.");
    results.push([
      r.result_id,
      null,
      null,
      assignmentId,
      r.learner,
      "fully graded",
      r.points,
      r.graded,
      null,
      null,
      task.section,
      null,
      null,
      null,
      null,
    ]);
  }
  const resultsCsv = csv(
    "sourcedId status dateLastModified lineItemSourcedId studentSourcedId scoreStatus score scoreDate comment textScore classSourcedId inProgress incomplete late missing",
    results,
  );
  return {
    lineItemsCsv,
    resultsCsv,
    exported: results.length,
    pending: progress.length - results.length,
  };
}
