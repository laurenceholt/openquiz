import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRoom, score } from "./room.mjs";
import { runCoach } from "../examples/tour/coach.js";

const json = (name) => JSON.parse(readFileSync(new URL("../examples/" + name + ".json", import.meta.url)));
const bank = json("bank"),
  graph = json("standards");
for (const item of bank) {
  test(item.itemType + " " + item.id + " · total " + item.tests.length + " scoring cases", () => {
    for (const [answer, expected] of item.tests) {
      if (expected === "invalid" || expected === "Incomplete") assert.throws(() => score(item, answer));
      else assert.equal(score(item, answer), expected === "Correct");
    }
  });
}
const school = json("school");
function prepare(saved) {
  let time = Date.now(),
    snapshot;
  const room = createRoom(
    bank,
    graph,
    school,
    saved,
    (state) => (snapshot = structuredClone(state)),
    () => time,
  );
  const teach = room.client("teacher1"),
    admin = room.client("admin1"),
    student = room.client("student1");
  const grant = async () => {
    const login = await teach("/me/agents", "POST", { agentName: "Practice coach", validHours: 1 });
    return { call: room.client(login.token), id: login.id };
  };
  return {
    room,
    teach,
    admin,
    student,
    grant,
    snapshot: () => snapshot,
    expire: () => {
      time += 3600000;
    },
  };
}
const root = "/classes/class1",
  path = root + "/assignments",
  practice = root + "/practice";
function submit(call, id, itemId, answer, submissionId = crypto.randomUUID()) {
  return call(practice + "/" + id + "/responses", "POST", { submissionId, itemId, answer });
}
test("a teacher sees only assigned classes and gains or loses access with the agent", async () => {
  const { teach, admin, grant } = prepare();
  const { call } = await grant();
  const url = "/admin/classes/class3/teachers/teacher1";
  assert.equal((await teach("/classes")).data.length, 2);
  await assert.rejects(() => teach("/classes/class3/learners"));
  await assert.rejects(() => teach(url, "PUT"));
  await assert.rejects(() => call(url, "PUT"));
  await admin(url, "PUT");
  assert.equal((await call("/classes/class3/learners")).data.length, 5);
  await admin(url, "DELETE");
  await assert.rejects(() => teach("/classes/class3/learners"));
  await assert.rejects(() => call("/classes/class3/learners"));
  assert.equal((await admin("/admin/teachers?classId=class3")).data.length, 1);
  await assert.rejects(() => admin(root + "/attempts"));
});
test("individual targeting, resume after reload, first score, cancellation and reopening", async () => {
  const { room, teach, student, snapshot } = prepare();
  const body = { title: "My lesson", learnerIds: ["student1"], itemIds: bank.slice(0, 4).map((q) => q.id) };
  const task = await teach(path, "POST", body, "first");
  const p = practice + "/" + task.id;
  assert.equal((await teach(path, "POST", body, "first")).id, task.id);
  await assert.rejects(() => teach(path, "POST", { ...body, title: "conflict" }, "first"));
  await assert.rejects(() => room.client("student2")(p));
  await assert.rejects(() => student(root + "/learners"));
  await assert.rejects(() => student("/items"));
  await assert.rejects(() => student(path, "POST", body, "denied"));
  assert.ok((await student(p)).items.every((i) => !i.rubric && !i.tests));
  assert.equal((await submit(student, task.id, body.itemIds[0], ["b"], "retry")).correct, false);
  assert.equal((await submit(student, task.id, body.itemIds[0], ["b"], "retry")).attemptNumber, 1);
  const again = prepare(snapshot());
  const working = await again.student(p);
  assert.equal(working.answeredCount, 1);
  assert.deepEqual(working.responses[0].answer, ["b"]);
  await assert.rejects(() => submit(again.student, task.id, body.itemIds[2], "2/0"));
  for (const [n, value] of [["a"], ["b", "a"], "2 1/2", { x: "a", y: "b", z: "a" }].entries()) {
    assert.equal((await submit(again.student, task.id, body.itemIds[n], value)).correct, true);
  }
  const result = await again.student(p);
  assert.deepEqual([result.correctCount, result.answeredCount, result.itemCount], [3, 4, 4]);
  const evidence = (await again.teach(root + "/attempts?assignmentId=" + task.id)).data;
  assert.equal(evidence.filter((r) => r.attemptNumber === 1 && r.correct).length, 3);
  await again.teach(path + "/" + task.id, "PATCH", { version: 1, status: "cancelled" });
  await assert.rejects(() => again.student(p));
  await again.teach(path + "/" + task.id, "PATCH", { version: 2, status: "active" });
  assert.equal((await again.student(p)).correctCount, 3);
});
test("whole class, small group and mixed-class rejection", async () => {
  const { teach, room } = prepare();
  const body = { title: "Group", itemIds: [bank[5].id] };
  assert.equal((await teach(path, "POST", { ...body, wholeClass: true }, "all")).learnerIds.length, 8);
  await assert.rejects(() =>
    teach(path, "POST", { ...body, learnerIds: ["student1", "student11"] }, "bad"),
  );
  const task = await teach(path, "POST", { ...body, learnerIds: ["student2", "student3"] }, "pair");
  await assert.rejects(() => room.client("student1")(practice + "/" + task.id));
  for (const id of ["student2", "student3"])
    assert.equal((await room.client(id)(practice + "/" + task.id)).itemCount, 1);
});
test("coach checks only the selected learner, can be revoked and avoids duplicate work", async () => {
  const { teach, student, grant } = prepare();
  const { call, id } = await grant();
  const run = () => runCoach(call, { classId: "class1", learnerId: "student1" });
  assert.ok(!(await run()).task);
  const lesson = (await student(practice)).data.find((t) => t.title === "Unit rates");
  await submit(student, lesson.id, bank[0].id, ["b"]);
  const follow = await run();
  assert.match(follow.message, /reversed/);
  assert.equal((await student(practice + "/" + follow.task)).itemCount, 2);
  assert.equal((await run()).task, follow.task);
  assert.deepEqual((await teach(path + "/" + follow.task)).learnerIds, ["student1"]);
  await assert.rejects(() => call("/me/agents"));
  await teach("/me/agents/" + id, "DELETE");
  await assert.rejects(run);
});
test("all correct, session isolation and expiration", async () => {
  const { student, expire, grant } = prepare();
  const { call } = await grant();
  const lesson = (await student(practice)).data.find((t) => t.title === "Unit rates");
  await submit(student, lesson.id, bank[0].id, ["a"]);
  assert.equal((await prepare().student(practice + "/" + lesson.id)).answeredCount, 0);
  const run = () => runCoach(call, { classId: "class1", learnerId: "student1" });
  assert.match((await run()).message, /correct/);
  expire();
  await assert.rejects(run);
});
test("sample school roster counts and first scores match assignment details", async () => {
  const { room, admin } = prepare();
  await assert.rejects(() => room.client(undefined)("/classes"));
  const sections = (await admin("/classes")).data;
  assert.equal(sections.length, 3);
  const students = room.accounts.filter((p) => p.role === "student");
  assert.equal(students.length, 19);
  for (const s of students) {
    const read = room.client(s.token);
    const [c] = (await read("/classes")).data;
    assert.equal(c.learnerCount, null);
    const list = "/classes/" + c.id + "/practice";
    for (const task of (await read(list)).data) {
      const detail = await read(list + "/" + task.id);
      assert.equal(task.answeredCount, detail.responses.length);
      assert.equal(task.correctCount, detail.responses.filter((r) => r.correct).length);
      assert.equal(task.itemCount, detail.items.length);
    }
  }
  for (const section of sections) {
    const [teacher] = (await admin("/admin/teachers?classId=" + section.id)).data;
    const roster = (await room.client(teacher.id)("/classes/" + section.id + "/learners")).data;
    assert.equal(section.learnerCount, roster.length);
  }
});
