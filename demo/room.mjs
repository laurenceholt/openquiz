// A disposable classroom for the standalone walkthrough. This is an in-browser
// model of the calls made by the walkthrough, never a school authorization layer.
function requireValue(condition, message = "That action isn't available in this demo.") {
  if (!condition) throw new Error(message);
}
const page = (data) => ({ data, nextCursor: null });
const whole = /^[+-]?\d+$/;
const decimal = /^([+-]?)(\d*)\.(\d+)$/;
const ratio = /^([+-]?)(\d+)\/(\d+)$/;
const mixed = /^(-?)(\d+) (\d+)\/(\d+)$/;

function number(value, forms) {
  const invalid =
    forms.length === 1
      ? {
          fraction: "Enter a fraction with a positive denominator.",
          mixed: "Enter a mixed number with a space after the whole number.",
          decimal: "Enter a decimal number.",
        }[forms[0]] || "Enter a whole number."
      : "Enter a number, fraction or mixed number. The denominator must be greater than zero.";
  requireValue(typeof value === "string", invalid);
  const text = value.trim().replaceAll("−", "-");
  requireValue(text.length <= 64, invalid);
  if (forms.includes("integer") && whole.test(text)) return [BigInt(text), 1n];
  const d = text.match(decimal);
  if (forms.includes("decimal") && d) return [BigInt(d[1] + d[2] + d[3]), 10n ** BigInt(d[3].length)];
  const f = text.match(ratio);
  if (forms.includes("fraction") && f && BigInt(f[3]) > 0n) return [BigInt(f[1] + f[2]), BigInt(f[3])];
  const m = text.match(mixed);
  if (forms.includes("mixed") && m && BigInt(m[3]) < BigInt(m[4])) {
    const denominator = BigInt(m[4]);
    return [(m[1] ? -1n : 1n) * (BigInt(m[2]) * denominator + BigInt(m[3])), denominator];
  }
  throw new Error(invalid);
}

export function score({ itemType, config, rubric }, answer) {
  const valid = (id) => typeof id === "string" && Object.hasOwn(config.options, id);
  if (itemType === "ShortAnswer") {
    const [a, b] = number(answer, config.forms);
    const [x, y] = number(rubric, ["integer", "decimal", "fraction", "mixed"]);
    return a * y === b * x;
  }
  if (itemType === "Matching") {
    const targets = Object.keys(config.targets);
    requireValue(
      answer &&
        typeof answer === "object" &&
        !Array.isArray(answer) &&
        Object.keys(answer).length === targets.length &&
        targets.every((id) => valid(answer[id])),
      "Select one answer for each row.",
    );
    requireValue(config.reuse || new Set(Object.values(answer)).size === targets.length);
    return targets.every((id) => answer[id] === rubric[id]);
  }
  requireValue(itemType === "MultipleChoice" || itemType === "MultipleResponse");
  requireValue(
    Array.isArray(answer) &&
      answer.length >= config.min &&
      answer.length <= config.max &&
      new Set(answer).size === answer.length &&
      answer.every(valid),
    "Check the number of selected answers.",
  );
  return answer.length === rubric.length && rubric.every((id) => answer.includes(id));
}

const prompt = ({ id, itemType, stem, config }) => ({ id, itemType, stem, config });
const publicTask = ({ id, classId, title, dueAt, createdAt, status, version }) => ({
  id,
  classId,
  title,
  dueAt,
  createdAt,
  status,
  version,
});

export function fixture(school, bank, now) {
  const accounts = [];
  const account = (name, role) => {
    let person = accounts.find((p) => p.name === name && p.role === role);
    if (!person) {
      const id = role + (accounts.filter((a) => a.role === role).length + 1);
      person = { id, name, role, token: id };
      accounts.push(person);
    }
    return person.id;
  };
  account(school.admin, "admin");
  for (const name of school.teachers) account(name, "teacher");
  const sections = school.classes.map((c, i) => ({
    id: "class" + (i + 1),
    title: c.title,
    subject: "Mathematics",
    students: c.students.map((name) => account(name, "student")),
    teachers: c.teachers.map((name) => account(name, "teacher")),
  }));
  const state = { tasks: [], answers: [], grants: {}, sections, requests: {} };
  const date = (offset) => new Date(now + offset * 86400000).toISOString();
  for (const sample of school.assignments) {
    const c = sections.find((s) => s.title === sample.classTitle);
    const id = "sample-" + (state.tasks.length + 1);
    const task = {
      id,
      classId: c.id,
      teacherId: c.teachers[0],
      agentName: null,
      title: sample.title,
      dueAt: date(sample.dueInDays),
      createdAt: date(Math.min(-1, sample.dueInDays - 2)),
      status: "active",
      version: 1,
      itemIds: sample.itemIds,
      learnerIds: [...c.students],
    };
    state.tasks.push(task);
    for (const [name, responses] of Object.entries(sample.responses)) {
      const learnerId = account(name, "student");
      requireValue(c.students.includes(learnerId));
      responses.forEach((answer, index) => {
        const item = bank.find((q) => q.id === task.itemIds[index]);
        state.answers.push({
          itemId: item.id,
          learnerId,
          answer,
          assignmentId: id,
          correct: score(item, answer),
          standardId: item.standard,
          attemptNumber: 1,
          submittedAt: date(Math.min(0, sample.dueInDays)),
        });
      });
    }
  }
  return { accounts, state };
}

// Both the local PostgreSQL application and this browser adapter present the same
// classroom operations to the UI. Only the dedicated demo may switch accounts.
export function createRoom(bank, graph, school, saved, persist = () => {}, now = Date.now) {
  const initial = fixture(school, bank, now());
  const { accounts } = initial;
  const state = saved || initial.state;
  const item = (id) => {
    const found = bank.find((i) => i.id === id);
    requireValue(found, "Question unavailable.");
    return found;
  };
  const active = (id) => {
    const grant = state.grants[id];
    return grant && grant.until > now() ? grant : null;
  };
  const person = (id) => accounts.find((a) => a.id === id);
  const listing = (p) => ({ id: p.id, displayName: p.name });
  const attemptRows = (task, id) =>
    state.answers.filter((a) => a.assignmentId === task.id && a.learnerId === id);
  const submitted = (task, id) => attemptRows(task, id).filter((r) => r.attemptNumber === 1);
  const studentSummary = (task, id) => {
    const responses = submitted(task, id);
    return {
      ...publicTask(task),
      itemCount: task.itemIds.length,
      answeredCount: responses.length,
      correctCount: responses.filter((r) => r.correct).length,
    };
  };
  function respond(task, learnerId, { itemId, submissionId, answer }) {
    requireValue(task.itemIds.includes(itemId) && submissionId);
    const rows = attemptRows(task, learnerId);
    const prior = rows.find((r) => r.submissionId === submissionId);
    if (prior) {
      requireValue(prior.itemId === itemId && JSON.stringify(prior.answer) === JSON.stringify(answer));
      return prior;
    }
    const revision = item(itemId);
    const entry = {
      assignmentId: task.id,
      learnerId,
      itemId,
      submissionId,
      answer,
      correct: score(revision, answer),
      standardId: revision.standard,
      attemptNumber: rows.filter((r) => r.itemId === itemId).length + 1,
      submittedAt: new Date(now()).toISOString(),
    };
    state.answers.unshift(entry);
    return entry;
  }
  function act(token, uri, method = "GET", body, key) {
    const url = new URL(uri, "https://demo.invalid");
    const path = url.pathname;
    const q = (name) => url.searchParams.get(name);
    const read = method === "GET";
    requireValue(typeof token === "string" && token.length > 0);
    const owner = accounts.find((p) => active(p.id)?.token === token);
    const who = owner || person(token);
    requireValue(who, "This connection expired. Approve the coach again.");
    const admin = who.role === "admin",
      teacher = who.role === "teacher";
    const classes = state.sections.filter(
      (c) => admin || (teacher ? c.teachers : c.students).includes(who.id),
    );
    const grant = active(who.id);
    if (read && path === "/me")
      return { personId: who.id, role: who.role, agentName: owner ? grant.agentName : null };
    if (read && path === "/classes")
      return page(
        classes.map((c) => ({
          id: c.id,
          title: c.title,
          subject: c.subject,
          learnerCount: who.role === "student" ? null : c.students.length,
        })),
      );
    if (path.startsWith("/admin/")) {
      requireValue(admin);
      if (read && path === "/admin/teachers") {
        const c = classes.find((c) => c.id === q("classId"));
        requireValue(!q("classId") || c);
        return page(
          accounts.filter((p) => p.role === "teacher" && (!c || c.teachers.includes(p.id))).map(listing),
        );
      }
      const [, scope, resource, id, sub, teacherId] = path.split("/");
      const c = classes.find((c) => c.id === id);
      requireValue(
        scope === "admin" &&
          resource === "classes" &&
          sub === "teachers" &&
          c &&
          person(teacherId)?.role === "teacher" &&
          ["PUT", "DELETE"].includes(method),
      );
      c.teachers = c.teachers.filter((t) => t !== teacherId);
      if (method === "PUT") c.teachers.push(teacherId);
      return;
    }
    if (path.startsWith("/me/agents")) {
      requireValue(teacher && !owner);
      if (read)
        return page(
          grant ? [{ id: grant.id, agentName: grant.agentName, expiresAt: grant.expiresAt }] : [],
        );
      if (method === "POST") {
        requireValue(!grant && body.validHours === 1);
        const id = crypto.randomUUID(),
          until = now() + 3600000;
        return (state.grants[who.id] = {
          id,
          token: "demo-" + id,
          agentName: body.agentName,
          until,
          expiresAt: new Date(until).toISOString(),
        });
      }
      requireValue(method === "DELETE" && path === "/me/agents/" + state.grants[who.id]?.id);
      delete state.grants[who.id];
      return;
    }
    if (path.startsWith("/classes/")) {
      const [, , cid, route, id, sub] = path.split("/");
      const c = classes.find((c) => c.id === cid);
      requireValue(c, "This class is unavailable for this account.");
      const tasks = state.tasks.filter((t) => t.classId === cid);
      if (route === "practice") {
        requireValue(who.role === "student");
        const mine = tasks.filter((t) => t.status === "active" && t.learnerIds.includes(who.id));
        if (read && !id) return page(mine.map((t) => studentSummary(t, who.id)));
        const task = mine.find((t) => t.id === id);
        requireValue(task, "This assignment is no longer available.");
        if (read)
          return {
            ...studentSummary(task, who.id),
            items: task.itemIds.map((i) => prompt(item(i))),
            responses: submitted(task, who.id).map(({ itemId, answer, correct, submittedAt }) => ({
              itemId,
              answer,
              correct,
              submittedAt,
            })),
          };
        requireValue(method === "POST" && sub === "responses");
        const { correct, attemptNumber, submissionId } = respond(task, who.id, body);
        return { correct, attemptNumber, submissionId };
      }
      requireValue(teacher);
      const learner = q("learnerId");
      requireValue(!learner || c.students.includes(learner));
      if (read && route === "learners" && !id) return page(c.students.map((i) => listing(person(i))));
      if (read && route === "activity")
        return page(
          tasks.map((t) => ({
            outcome: 201,
            agentName: t.agentName,
            teacherId: t.teacherId,
            resourceId: t.id,
          })),
        );
      if (route === "assignments") {
        const task = tasks.find((t) => t.id === id);
        if (read && !id) return page(tasks.filter((t) => !learner || t.learnerIds.includes(learner)));
        if (read) {
          requireValue(task);
          return task;
        }
        if (method === "PATCH") {
          requireValue(
            task && body.version === task.version && ["active", "cancelled"].includes(body.status),
          );
          task.status = body.status;
          task.version++;
          return task;
        }
        requireValue(method === "POST" && !id && key && body.title.trim() && body.title.length <= 180);
        requireValue(!!body.wholeClass !== !!body.learnerIds);
        const recipients = body.wholeClass ? [...c.students] : body.learnerIds;
        requireValue(
          recipients.length &&
            new Set(recipients).size === recipients.length &&
            recipients.every((s) => c.students.includes(s)),
        );
        requireValue(body.itemIds.length && new Set(body.itemIds).size === body.itemIds.length);
        body.itemIds.forEach(item);
        const request = token + "/" + key;
        const previous = state.requests[request];
        const fingerprint = JSON.stringify([cid, body]);
        if (previous) {
          requireValue(previous.fingerprint === fingerprint);
          return tasks.find((t) => t.id === previous.id);
        }
        const result = {
          id: crypto.randomUUID(),
          version: 1,
          title: body.title,
          learnerIds: recipients,
          itemIds: [...body.itemIds],
          classId: cid,
          teacherId: who.id,
          agentName: owner ? grant.agentName : null,
          createdAt: new Date(now()).toISOString(),
          status: "active",
          dueAt: body.dueAt || null,
        };
        state.requests[request] = { fingerprint, id: result.id };
        state.tasks.unshift(result);
        return result;
      }
      if (read && (route === "attempts" || (route === "learners" && id === "progress"))) {
        const rows = state.answers.filter(
          (r) =>
            tasks.some((t) => t.id === r.assignmentId) &&
            c.students.includes(r.learnerId) &&
            (!learner || learner === r.learnerId) &&
            (!q("assignmentId") || r.assignmentId === q("assignmentId")) &&
            (!q("standardId") || r.standardId === q("standardId")),
        );
        if (route === "attempts") return page(rows);
        const first = rows.filter((r) => r.attemptNumber === 1);
        return page(
          first.length
            ? [{ firstAttempts: first.length, firstCorrect: first.filter((r) => r.correct).length }]
            : [],
        );
      }
    }
    requireValue(teacher && classes.length && read);
    if (q("release")) requireValue(q("release") === graph.release);
    if (path === "/standards")
      return page(
        Object.entries(graph.standards)
          .filter(([, s]) => !q("code") || s.code === q("code"))
          .map(([id, s]) => ({ id, code: s.code, release: graph.release })),
      );
    if (path.startsWith("/standards/")) {
      const id = path.split("/").pop(),
        links = [];
      for (const [from, to, kind] of graph.links) {
        const prior = kind === "buildsTowards" && to === id;
        if (prior || (kind === "hasStandardAlignment" && from === id)) {
          const targetId = prior ? from : to;
          links.push({
            targetId,
            code: graph.standards[targetId].code,
            relation: prior ? "hasPrerequisite" : kind,
          });
        }
      }
      return { links };
    }
    const detail = (i) => ({
      ...prompt(i),
      grade: i.grade,
      standardCode: graph.standards[i.standard].code,
      primaryStandardId: i.standard,
      release: graph.release,
    });
    if (path === "/items")
      return page(
        bank
          .filter(
            (i) =>
              (!q("standardId") || i.standard === q("standardId")) &&
              (!q("grade") || i.grade === q("grade")),
          )
          .map(detail),
      );
    if (path.startsWith("/items/")) {
      const i = item(path.split("/").pop());
      return { ...detail(i), rubric: i.rubric };
    }
    throw Error("Unknown demo operation.");
  }
  return {
    accounts,
    connection: active,
    client:
      (token) =>
      async (path, method = "GET", body, key) => {
        const result = act(token, path, method, structuredClone(body), key);
        if (method !== "GET") persist(state);
        return structuredClone(result);
      },
  };
}
