// End-to-end coverage using a fresh local cluster. Never use the configured
// school database or a production connection here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { searchBank, previewBank, pinBank } from "./adapter.ts";
import { importPack, readPack } from "./import.ts";
import { synthetic } from "./synthetic.ts";

const fixtures = !process.argv[2];
const pack = fixtures ? synthetic() : await readPack(process.argv[2]);
const root = mkdtempSync("/tmp/oq_external_");
const dir = join(root, "data");
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith("PG")),
);
function pgctl(...args: string[]) {
  execFileSync("pg_ctl", ["-D", dir, "-w", ...args], {
    env: environment,
    stdio: ["ignore", "ignore", "inherit"],
  });
}
let running = false;
try {
  execFileSync(
    "initdb",
    [
      "-D",
      dir,
      "-U",
      "test_admin",
      "--no-locale",
      "-E",
      "UTF8",
      "--auth-host=reject",
      "--auth-local=trust",
    ],
    { env: environment, stdio: ["ignore", "ignore", "inherit"] },
  );
  pgctl(
    "-l",
    join(root, "server.log"),
    "-o",
    "-h '' -k " +
      root +
      " -c unix_socket_permissions=0700 -c max_connections=24 -c shared_buffers=32MB",
    "start",
  );
  running = true;
  const db = { host: root, user: "test_admin", database: "postgres" };
  const bank = new pg.Client(db);
  const school = new pg.Pool({ ...db, database: "school", max: 3 });
  await bank.connect();
  try {
    await bank.query("CREATE DATABASE school");
    await bank.query(
      readFileSync(new URL("./schema.sql", import.meta.url), "utf8"),
    );
    const migrationDir = new URL("../migrations/", import.meta.url);
    for (const f of readdirSync(migrationDir)
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await school.query(readFileSync(new URL(f, migrationDir), "utf8"));
    await importPack(bank, pack);
    const result = await importPack(bank, pack);
    assert.equal(result.items, pack.catalog_item.length);
    const altered = structuredClone(pack);
    altered.catalog_item[0].stem += " (changed)";
    await assert.rejects(importPack(bank, altered), /Revision conflict/);
    process.env.OQ_BANK_DATABASE_URL =
      "postgresql:///postgres?host=" +
      encodeURIComponent(root) +
      "&user=test_admin";
    if (fixtures) {
      assert.equal((await searchBank(bank)).data.length, result.items);
      assert.ok(await previewBank(bank, pack.catalog_item[0].id));
    }
    const { handle } = await import(
      new URL("../school-ts/src/server.ts", import.meta.url).href
    );
    const { score } = await import(
      new URL("../school-ts/src/math/index.ts", import.meta.url).href
    );
    for (const i of pack.catalog_item) {
      const item = {
        itemType: i.item_type,
        config: i.config,
        rubric: i.rubric,
      };
      assert.ok(score(item, i.rubric));
      if (i.config.input === "algebra") {
        const variable = i.config.variables[0];
        assert.ok(
          score(item, "(" + i.rubric + ") + " + variable + " - " + variable),
        );
        assert.equal(score(item, "(" + i.rubric + ") + 1"), false);
      }
    }
    const page = await searchBank(bank, { limit: 1 });
    if (page.nextCursor) {
      const page2 = await searchBank(bank, {
        cursor: page.nextCursor,
        limit: 1,
      });
      assert.notEqual(page.data[0].id, page2.data[0].id);
    }
    const sql = async (s: string, params: unknown[] = []) =>
      (await school.query(s, params)).rows;
    const [{ id: schoolId }] = await sql(
      "INSERT INTO organization(name) VALUES ('Sample School') RETURNING id",
    );
    const [{ id: classId }] = await sql(
      "INSERT INTO course_section(school_id,title,subject) VALUES ($1,'Example Math','Mathematics') RETURNING id",
      [schoolId],
    );
    const tokens: Record<string, string> = {};
    for (const role of ["teacher", "student", "admin"]) {
      const [{ id }] = await sql(
        "INSERT INTO person(school_id,display_name,role) VALUES ($1,'Sample',$2) RETURNING id",
        [schoolId, role],
      );
      if (role !== "admin")
        await sql(
          "INSERT INTO organization_person_role(school_id,class_id,person_id,role) VALUES ($1,$2,$3,$4)",
          [schoolId, classId, id, role],
        );
      tokens[role] = randomUUID();
      await sql(
        "INSERT INTO credential(school_id,person_id,digest,agent_name,expires_at) VALUES ($1,$2,$3,$4,now()+interval '5 minutes')",
        [
          schoolId,
          id,
          createHash("sha256").update(tokens[role]).digest(),
          role === "teacher" ? "Sample teacher agent" : null,
        ],
      );
    }
    async function request(
      route: string,
      payload?: object,
      expected = payload ? 201 : 200,
      who = "teacher",
      key = "verify",
    ) {
      const headers: Record<string, string> = {
        "Idempotency-Key": key,
        "content-type": "application/json",
      };
      if (who) headers.Authorization = "Bearer " + tokens[who];
      const r = await handle(
        new Request("http://localhost/api/v1/" + route, {
          method: payload ? "POST" : "GET",
          headers,
          body: payload ? JSON.stringify(payload) : undefined,
        }),
        school,
      );
      assert.equal(r.status, expected, route + " returned HTTP " + r.status);
      return await r.json();
    }
    await request("external-bank/items", undefined, 401, "");
    await request("external-bank/items", undefined, 403, "student");
    await request("external-bank/items", undefined, 403, "admin");
    if (fixtures) {
      const empty = await request("external-bank/items?grade=2");
      assert.match(empty.message, /grade 2/i);
      const catalog = await request("catalog");
      assert.equal(catalog.data.length, 4);
      const id = catalog.data[0].id;
      const preview = await request("catalog/" + id);
      assert.ok(preview.layout.body.length && !("rubric" in preview));
    }
    const choices: string[] = [];
    const queries = fixtures
      ? ["state=TX&grade=6", "state=NY&standard=ADD", "state=CA&standard=LABEL"]
      : [
          "state=TX&grade=5",
          "state=NY&grade=6&standard=NY-6.RP.2",
          "state=CA&grade=6",
        ];
    for (const query of queries) {
      const listing = await request("external-bank/items?limit=1&" + query);
      assert.equal(listing.data.length, 1);
      assert.ok(!("rubric" in listing.data[0]));
      const id = listing.data[0].id;
      const preview = await request("external-bank/items/" + id);
      assert.ok(
        preview.layout.body.length &&
          !("rubric" in preview) &&
          preview.reviewStatus,
      );
      choices.push(id);
    }
    assert.equal(
      (await sql("SELECT count(*)::int AS n FROM assessment_item"))[0].n,
      0,
    );
    const payload = { title: "Cross-state practice", itemIds: choices };
    const quiz = await request("quizzes", payload);
    assert.equal(quiz.itemIds.length, 3);
    assert.deepEqual(await request("quizzes", payload), quiz);
    assert.deepEqual(
      (await request("quizzes/" + quiz.quizId)).itemIds,
      quiz.itemIds,
    );
    assert.ok(quiz.itemIds.every((id: string, i: number) => id !== choices[i]));
    const actual = await sql(
      "SELECT catalog_id FROM assessment_item WHERE school_id=$1 AND id=ANY($2::uuid[]) ORDER BY array_position($2::uuid[],id)",
      [schoolId, quiz.itemIds],
    );
    assert.deepEqual(
      actual.map((x) => x.catalog_id),
      choices,
    );
    const mixed = await request(
      "quizzes",
      { title: "Mix", itemIds: [quiz.itemIds[0], choices[1]] },
      201,
      "teacher",
      "mix",
    );
    assert.deepEqual(mixed.itemIds, quiz.itemIds.slice(0, 2));
    await request(
      "quizzes",
      { title: "Unknown", itemIds: [choices[0], randomUUID()] },
      404,
      "teacher",
      "invalid",
    );
    assert.equal(
      (await sql("SELECT count(*)::int AS n FROM assessment_item"))[0].n,
      3,
    );
    const other = await school.connect();
    try {
      await other.query("BEGIN");
      const {
        rows: [{ id }],
      } = await other.query(
        "INSERT INTO organization(name) VALUES ('Separate School') RETURNING id",
      );
      const pinned = await pinBank(bank, other, id, choices);
      assert.ok(pinned.every((k) => !quiz.itemIds.includes(k)));
      await assert.rejects(pinBank(bank, other, id, quiz.itemIds), {
        status: 404,
      });
      await other.query("ROLLBACK");
    } finally {
      other.release();
    }
    if (fixtures) {
      const assigned = await request(
        "classes/" + classId + "/assignments",
        { title: "From teacher picker", itemIds: choices, wholeClass: true },
        201,
        "teacher",
        "picker",
      );
      assert.deepEqual(assigned.itemIds, quiz.itemIds);
      // Retire only a synthetic revision in this disposable fixture database.
      await bank.query(
        "UPDATE public.oq_bank_catalog_item SET published=false WHERE id=$1",
        [choices[0]],
      );
      for (const source of ["external-bank/items", "catalog"]) {
        const page = await request(source);
        assert.equal(page.data.length, 3);
        assert.ok(!page.data.some((q: any) => q.id === choices[0]));
        await request(source + "/" + choices[0], undefined, 404);
      }
      await request("quizzes", payload, 404, "teacher", "retired");
      await request(
        "classes/" + classId + "/assignments",
        { title: "Retired", itemIds: choices, wholeClass: true },
        404,
        "teacher",
        "retired",
      );
      assert.equal(
        (
          await request(
            "classes/" + classId + "/practice/" + assigned.id,
            undefined,
            200,
            "student",
          )
        ).items.length,
        3,
      );
    }
    // Original data can go offline. New work using the selected school revision
    // must still render, save and score without reading the external bank.
    delete process.env.OQ_BANK_DATABASE_URL;
    const task = await request(
      "classes/" + classId + "/assignments",
      {
        title: payload.title,
        quizRevisionId: quiz.quizRevisionId,
        wholeClass: true,
      },
      201,
      "teacher",
      "assign",
    );
    const practice = "classes/" + classId + "/practice/" + task.id;
    const student = await request(practice, undefined, 200, "student");
    assert.equal(student.items.length, 3);
    for (const [index, item] of student.items.entries()) {
      assert.ok(item.layout.body.length && !("rubric" in item));
      const answer = pack.catalog_item.find(
        (i) => i.id === choices[index],
      )!.rubric;
      const attempt = await request(
        practice + "/responses",
        { itemId: item.id, submissionId: randomUUID(), answer },
        201,
        "student",
      );
      assert.equal(attempt.correct, true);
    }
    assert.equal(
      (await request(practice, undefined, 200, "student")).correctCount,
      3,
    );
    await sql(
      "UPDATE organization_person_role SET active=false WHERE role='teacher'",
    );
    await request("external-bank/items", undefined, 403);
    console.log(
      "Passed import, idempotency, revision protection, " +
        result.items +
        " scoring checks, three-state quiz, mixed IDs, school isolation, role checks, assignment, student delivery and scoring.",
    );
  } finally {
    await school.end();
    await bank.end();
  }
} finally {
  if (running) pgctl("-m", "fast", "stop");
  rmSync(root, { recursive: true, force: true });
}
