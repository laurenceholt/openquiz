import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { getDatabase } from "@netlify/database";
import { gzipSync } from "node:zlib";
import { loadPack } from "./catalog.mjs";
import { handle } from "./api.mjs";
import { runCoach } from "../examples/tour/coach.js";

const origin = "https://example.invalid";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const sql = readdirSync("netlify/database/migrations")
  .filter((n) => /^\d+_/.test(n))
  .sort()
  .map((p) => read("netlify/database/migrations/" + p + "/migration.sql"));
// Run the same assertions on a fresh public checkout without any private data.
function samplePack() {
  const items = JSON.parse(read("examples/bank.json"));
  items.push({ ...items[0], id: crypto.randomUUID() });
  const { standards, release } = JSON.parse(read("examples/standards.json"));
  return {
    competency_framework: [],
    competency_definition: [],
    catalog_item: items.map((q) => ({
      id: q.id,
      family_id: q.id,
      variant_id: "example-" + q.id,
      state: q.itemType === "MultipleChoice" ? "NY" : "CA",
      grade: q.grade,
      stem: q.stem,
      item_type: q.itemType,
      config: q.config,
      rubric: q.rubric,
      variant: 1,
      review_status: "demo",
      presentation: gzipSync(JSON.stringify({ body: [q.stem] })).toString("base64"),
    })),
    catalog_alignment: items.flatMap((q, i) =>
      (i === 0 ? [q.standard, Object.keys(standards).find((id) => id !== q.standard)] : [q.standard]).map(
        (id, j) => ({
          catalog_id: q.id,
          release,
          standard_id: id,
          kind: "standard",
          source_label: standards[id].code,
          primary_alignment: j === 0,
        }),
      ),
    ),
  };
}
test("hosted and Python schemas agree", () => {
  assert.equal(sql[4], read("migrations/007_delivery.sql"));
  assert.equal(sql[0], read("migrations/001_core.sql"));
  assert.equal(sql[2], read("migrations/002_catalog.sql"));
  assert.equal(sql[3], read("migrations/003_follow_up.sql"));
});
const connectionString = process.env.OQ_TEST_URL;
function device(pool) {
  const cookies = new Map();
  async function send(path, method = "GET", body, key, token, expected = 200, otherOrigin = origin) {
    const headers = new Headers({
      "X-OpenQuizMe": "1",
      Origin: otherOrigin,
      "Content-Type": "application/json",
      Cookie: [...cookies].map(([k, v]) => k + "=" + v).join("; "),
    });
    if (token)
      headers.set(
        token.length === 36 ? "X-OQ-Profile" : "Authorization",
        token.length === 36 ? token : "Bearer " + token,
      );
    if (key) headers.set("Idempotency-Key", key);
    const req = new Request(origin + "/api/v1" + path, { method, body: JSON.stringify(body), headers });
    const result = await handle(req, pool);
    for (const cookie of result.headers.getSetCookie()) {
      assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
      const [k, v] = cookie.split(";")[0].split("=");
      if (v) cookies.set(k, v);
      else cookies.delete(k);
    }
    assert.match(result.headers.get("cache-control"), /no-store/);
    const data = await result.json();
    assert.equal(result.status, expected, method + " " + path + " " + (data.detail || ""));
    return data;
  }
  return {
    session: () => send("/demo/session", "POST"),
    send,
    client: (token) => (path, method, body, key, status) => send(path, method, body, key, token, status),
  };
}
test(
  "two devices share SQL assignments, responses and first scores",
  { skip: !connectionString },
  async (t) => {
    assert.ok(
      connectionString.startsWith("postgresql:///postgres?user=oq_tour&host=%2Ftmp%2Foq_"),
      "Use the isolated test launcher",
    );
    const { pool } = getDatabase({ connectionString });
    t.after(() => pool.end());
    for (const file of sql) await pool.query(file);
    const mac = device(pool),
      phone = device(pool),
      stranger = device(pool);
    const initial = await mac.session();
    assert.equal(initial.accounts.length, 23);
    assert.deepEqual(await mac.session(), initial);
    const profile = (name) => initial.accounts.find((a) => a.name === name).id;
    const teacher = mac.client(profile("Maya Chen")),
      sam = profile("Sam Rivera"),
      ava = profile("Ava Patel");
    const classes = (await teacher("/classes")).data;
    assert.deepEqual(
      classes.map((c) => c.learnerCount),
      [8, 6],
    );
    const root = "/classes/" + classes[0].id;
    assert.equal((await teacher(root + "/learners")).data.length, 8);
    assert.equal((await teacher(root + "/assignments")).data.length, 2);
    const bank = (await teacher("/items")).data;
    const itemIds = bank.filter((q) => q.standardCode === "6.RP.A.1").map((q) => q.id);
    assert.equal(itemIds.length, 2);
    const taskBody = { learnerIds: [sam], title: "Device handoff", itemIds };
    const assign = () => teacher(root + "/assignments", "POST", taskBody, "one");
    const task = await assign();
    assert.equal((await assign()).id, task.id);
    const path = root + "/practice/" + task.id;
    await t.test("timed assessment, draft handoff, teacher grid and manual release", async () => {
      const delivery = await teacher(
        root + "/assignments",
        "POST",
        {
          ...taskBody,
          mode: "assessment",
          scoreRelease: "manual",
          timeLimitMinutes: 10,
          shuffleItems: true,
        },
        "timed",
      );
      const player = root + "/practice/" + delivery.id;
      const board = root + "/assignments/" + delivery.id;
      const child = mac.client(sam);
      await child(player, "GET", undefined, null, 409);
      const start = await child(player + "/start", "POST", {});
      assert.ok(start.deadline);
      assert.equal((await child(player + "/start", "POST", {})).deadline, start.deadline);
      const draft = { answer: ["b"], version: 0 };
      await child(player + "/drafts/" + itemIds[0], "PUT", draft);
      await child(player + "/drafts/" + itemIds[0], "PUT", draft, null, 409);
      assert.deepEqual((await child(player)).drafts[0].answer, ["b"]);
      await child(player + "/signals", "POST", { kind: "hidden" });
      const answer = async (idx) =>
        child(player + "/responses", "POST", {
          itemId: itemIds[idx],
          answer: [idx ? "a" : "b"],
          submissionId: randomUUID(),
        });
      assert.equal((await answer(0)).correct, null);
      assert.equal((await answer(1)).correct, null);
      const hidden = await child(player);
      assert.equal(hidden.correctCount, null);
      assert.equal(hidden.responses[0].correct, null);
      assert.equal(hidden.drafts.length, 0);
      await child(
        player + "/responses",
        "POST",
        { itemId: itemIds[0], answer: ["b"], submissionId: randomUUID() },
        null,
        409,
      );
      const grid = await teacher(board + "/grid");
      assert.equal(grid.rows[0].departures, 1);
      assert.equal(Object.keys(grid.rows[0].answers).length, 2);
      await child(board + "/grid", "GET", undefined, null, 403);
      await teacher(board + "/release-scores", "POST", {});
      assert.equal(typeof (await child(player)).correctCount, "number");
    });
    const another = await stranger.session();
    assert.notEqual(another.accounts[0].id, initial.accounts[0].id);
    await stranger.client(profile("Maya Chen"))(root + "/assignments", "GET", undefined, null, 401);
    await mac.client(ava)(path, "GET", undefined, null, 404);
    await mac.send("/demo/session", "POST", undefined, null, null, 403, "https://wrong.invalid");
    await teacher(root + "/phone", "POST", { learnerId: ava, assignmentId: task.id }, null, 404);
    const pair = () => teacher(root + "/phone", "POST", { learnerId: sam, assignmentId: task.id });
    const ticket = await pair();
    assert.match(ticket.qr, /^data:image\/png;base64,/);
    assert.equal(
      (await phone.send("/demo/join", "POST", { code: ticket.code.toLowerCase() })).assignmentId,
      task.id,
    );
    await stranger.send("/demo/join", "POST", { code: ticket.code }, null, null, 400);
    const mobile = await phone.session();
    assert.deepEqual(
      mobile.accounts.map((a) => a.id),
      [sam],
    );
    const student = phone.client(sam);
    await phone.client(ava)(root + "/practice", "GET", undefined, null, 403);
    await phone.client(profile("Maya Chen"))(root + "/assignments", "GET", undefined, null, 403);
    await student("/items", "GET", undefined, null, 403);
    await student(root + "/phone", "POST", { learnerId: sam }, null, 403);
    const quiz = await student(path);
    assert.equal(quiz.responses.length, 0);
    assert.deepEqual(
      quiz.items.map((i) => i.id),
      itemIds,
    );
    assert.ok(!JSON.stringify(quiz).includes("rubric"));
    const submit = (call, body) => call(path + "/responses", "POST", body);
    const first = { itemId: itemIds[0], submissionId: randomUUID(), answer: ["b"] };
    const [r, retry] = await Promise.all([submit(student, first), submit(mac.client(sam), first)]);
    assert.equal(r.id, retry.id);
    assert.equal((await mac.client(sam)(path)).answeredCount, 1);
    assert.equal(
      (await submit(student, { ...first, answer: ["a"], submissionId: randomUUID() })).attemptNumber,
      2,
    );
    const second = await submit(student, {
      ...first,
      itemId: itemIds[1],
      submissionId: randomUUID(),
      answer: ["a"],
    });
    const finished = await student(path);
    assert.equal(finished.answeredCount, 2);
    assert.equal(finished.correctCount, Number(r.correct) + Number(second.correct));
    const evidence = (await teacher(root + "/attempts?assignmentId=" + task.id)).data;
    assert.equal(evidence.filter((v) => v.attemptNumber === 1 && v.correct).length, finished.correctCount);
    const cancel = (status) =>
      teacher(root + "/assignments/" + task.id, "PATCH", { status, version: status === "active" ? 2 : 1 });
    await cancel("cancelled");
    await student(path, "GET", undefined, null, 404);
    await cancel("active");
    assert.equal((await student(path)).answeredCount, 2);
    const follow = await teacher(
      root + "/assignments",
      "POST",
      { wholeClass: true, title: "Second practice", itemIds },
      "whole",
    );
    assert.equal(follow.learnerIds.length, 8);
    assert.ok((await student(root + "/practice")).data.some((x) => x.id === follow.id));
    await student("/catalog", "GET", undefined, null, 403);
    let catalog = await teacher("/catalog");
    if (!catalog.data.length) {
      await loadPack(pool, samplePack());
      catalog = await teacher("/catalog");
    }
    assert.ok(catalog.data.length);
    await t.test("shared variants, teacher filtering, private scoring and school isolation", async () => {
      const questions = catalog.data;
      const types = ["MultipleChoice", "MultipleResponse", "Matching", "ShortAnswer"];
      const subset = types.map((type, i) =>
        questions.find((q) => q.itemType === type && q.state === (i ? "CA" : "NY")),
      );
      assert.ok(subset.every(Boolean));
      assert.ok(!JSON.stringify(catalog).includes('"rubric":'));
      assert.ok(questions.every((q) => !q.config && !q.layout && q.standardIds.length > 0));
      const dual = questions.find((q) => q.standardIds.length > 1);
      const sample = await teacher(
        "/catalog?state=" +
          dual.state +
          "&grade=" +
          encodeURIComponent(dual.grade) +
          "&standard=" +
          dual.standardIds[1],
      );
      assert.ok(sample.data.some((q) => q.id === dual.id));
      assert.ok(
        sample.data.every(
          (q) =>
            q.state === dual.state && q.grade === dual.grade && q.standardIds.includes(dual.standardIds[1]),
        ),
      );
      const preview = await teacher("/catalog/" + subset[0].id);
      assert.ok(preview.layout.body.length && preview.config.options && !preview.rubric);
      await student("/catalog/" + subset[0].id, "GET", undefined, null, 403);
      const ids = subset.map((q) => q.id);
      const create = (client, root, learner, key, questions) =>
        client(
          root + "/assignments",
          "POST",
          { title: "Mixed practice", learnerIds: [learner], itemIds: questions },
          key,
        );
      const mixed = await create(teacher, root, sam, "mixed", [...ids, itemIds[0]]);
      assert.deepEqual(await create(teacher, root, sam, "mixed", [...ids, itemIds[0]]), mixed);
      const again = await create(teacher, root, sam, "again", ids);
      assert.deepEqual(again.itemIds, mixed.itemIds.slice(0, 4));
      const items = (await teacher("/items?assignmentId=" + mixed.id)).data;
      assert.equal(items.length, 5);
      assert.equal(items.filter((x) => x.catalogId).length, 4);
      assert.equal((await teacher("/items")).data.length, 9);
      const phonePath = root + "/practice/" + mixed.id;
      const test = (await student(phonePath)).items;
      assert.deepEqual(
        test.map((q) => q.id),
        mixed.itemIds,
      );
      assert.deepEqual(test[0].layout, preview.layout);
      assert.ok(!JSON.stringify(test).includes('"rubric":'));
      for (const [i, question] of subset.entries()) {
        const answer = (await pool.query("SELECT rubric FROM catalog_item WHERE id=$1", [question.id]))
          .rows[0].rubric;
        assert.equal(test[i].itemType, question.itemType);
        assert.ok(
          (
            await student(phonePath + "/responses", "POST", {
              submissionId: randomUUID(),
              itemId: test[i].id,
              answer,
            })
          ).correct,
        );
      }
      assert.equal((await mac.client(sam)(phonePath)).correctCount, 4);
      const different = stranger.client(another.accounts.find((a) => a.name === "Maya Chen").id);
      await different("/items/" + test[0].id, "GET", undefined, null, 404);
      const otherRoot = "/classes/" + (await different("/classes")).data[0].id;
      const other = await create(
        different,
        otherRoot,
        another.accounts.find((a) => a.name === "Sam Rivera").id,
        "other",
        ids,
      );
      assert.ok(other.itemIds.every((id) => !mixed.itemIds.includes(id)));
    });
    const next = await pair();
    await pool.query("UPDATE demo_phone SET code_until=now()-interval '1 second'");
    await stranger.send("/demo/join", "POST", { code: next.code }, null, null, 400);
    assert.equal((await phone.session()).accounts.length, 1);
    await teacher(root + "/phone/" + sam, "DELETE");
    assert.equal((await phone.session()).expired, true);
    await student(path, "GET", undefined, null, 401);
    await phone.send("/demo/leave", "POST");
    assert.equal((await phone.session()).paired, false);
    const login = await teacher("/me/agents", "POST", { agentName: "Practice coach", validHours: 1 });
    const coach = mac.client(login.token);
    await t.test("delegated follow-up is scoped, linked and idempotent", async () => {
      const eli = profile("Eli Brooks");
      const source = (await coach(root + "/assignments?learnerId=" + eli)).data.find(
        (t) => t.title === "Unit rates",
      );
      const path = root + "/assignments/" + source.id + "/follow-up?learnerId=";
      await mac.client(eli)(path + eli, "GET", undefined, null, 403);
      assert.equal((await coach(path + ava)).status, "all_correct");
      assert.equal((await coach(path + profile("Lila Kim"))).status, "incomplete");
      const preview = await coach(path + eli);
      assert.equal(preview.status, "ready");
      assert.equal(preview.missedCount, 2);
      assert.deepEqual(preview.items[0].sourceNumbers, [1, 4]);
      assert.ok(preview.items.length > 0 && preview.items.length <= 3);
      assert.ok(preview.items.every((q) => q.layout && q.reason === "new_family" && !q.rubric));
      const req = {
        title: "More unit rates",
        followUpFor: source.id,
        learnerIds: [eli],
        itemIds: [preview.items[0].id],
      };
      await coach(root + "/assignments", "POST", { ...req, itemIds: [source.itemIds[0]] }, "wrong", 409);
      const sent = await coach(root + "/assignments", "POST", req, "coach-follow");
      assert.equal(sent.followUpFor, source.id);
      assert.equal(sent.agentName, "Practice coach");
      assert.equal((await coach(root + "/assignments", "POST", req, "coach-follow")).id, sent.id);
      assert.equal((await teacher(path + eli)).existingAssignmentId, sent.id);
      await teacher(root + "/assignments", "POST", req, "duplicate", 409);
      const delivery = await mac.client(eli)(root + "/practice/" + sent.id);
      assert.deepEqual(delivery.items[0].layout, preview.items[0].layout);
      assert.ok(!delivery.items[0].rubric);
    });
    const suggestion = await runCoach(coach, { classId: classes[0].id, learnerId: profile("Eli Brooks") });
    assert.ok(suggestion.task);
    await teacher("/me/agents/" + login.id, "DELETE");
    await coach("/classes", "GET", undefined, null, 401);
    const replacement = await pair();
    const competing = await Promise.allSettled(
      [phone, stranger].map((d) => d.send("/demo/join", "POST", { code: replacement.code })),
    );
    assert.equal(competing.filter((v) => v.status === "fulfilled").length, 1);
    assert.match(competing.find((v) => v.status === "rejected").reason.message, /code is invalid/);
    const renewed = await mac.send("/demo/fresh", "POST");
    assert.notEqual(renewed.accounts[0].id, initial.accounts[0].id);
    assert.equal((await (competing[0].status === "fulfilled" ? phone : stranger).session()).expired, true);
  },
);

test("teacher question requests share one GET without a request body", async (t) => {
  const { api } = await import("./transport.js");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    calls++;
    const r = new Request(origin + path, options);
    assert.equal(r.method, "GET");
    assert.equal(r.body, null);
    return Response.json({ data: [{ id: "a" }, { id: "b" }] });
  });
  const call = api("profile:" + randomUUID());
  assert.deepEqual(await Promise.all([call("/items/a"), call("/items/b")]), [{ id: "a" }, { id: "b" }]);
  assert.equal(calls, 1);
});
