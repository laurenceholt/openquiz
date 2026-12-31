// Run with OPENQUIZME_TEST_DATABASE_URL pointing to a throwaway PostgreSQL instance.
// Provider traffic is simulated locally. The real HTTP handlers verify each signed token.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { database, DB, issue, digest } from "../core.ts";
import { handle } from "../server.ts";

const base = process.env.OPENQUIZME_TEST_DATABASE_URL;
test("School sign-in and LMS launch", { skip: !base }, async (t) => {
  const schema = "oq_test_" + randomUUID().replaceAll("-", "");
  const address = new URL(base!);
  address.searchParams.set("search_path", schema);
  const pool = database(String(address)),
    client = await pool.connect();
  const db = new DB(client);
  const environment = { ...process.env };
  t.after(async () => {
    process.env = environment;
    await client.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    client.release();
    await pool.end();
  });
  await client.query("CREATE SCHEMA " + schema);
  assert.equal(await db.fetchval("SELECT current_schema()"), schema);
  const migrations = new URL("../../../migrations/", import.meta.url);
  for (const name of (await readdir(migrations))
    .filter((s) => s.endsWith(".sql"))
    .sort()) {
    await client.query(await readFile(new URL(name, migrations), "utf8"));
  }
  const school = await db.fetchval(
    "INSERT INTO organization(name,login_code) VALUES('Maple','maple') RETURNING id",
  );
  const person = (role: string) =>
    db.fetchval(
      "INSERT INTO person(school_id,display_name,role) VALUES($1,$2,$2) RETURNING id",
      school,
      role,
    );
  const student = await person("student"),
    admin = await person("admin"),
    teacher = await person("teacher");
  const section = await db.fetchval(
    "INSERT INTO course_section(school_id,title,subject) VALUES($1,'Math 6','Math') RETURNING id",
    school,
  );
  await db.execute(
    "INSERT INTO organization_person_role(school_id,class_id,person_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'teacher')",
    school,
    section,
    student,
    teacher,
  );
  const staff = (await issue(db, school, admin, 1)).token,
    instructor = await issue(db, school, teacher, 1);
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const keys = [{ ...(await exportJWK(publicKey)), kid: "test" }];
  const issuer = "https://accounts.example.school",
    origin = "https://tool.example",
    clientId = "quiz";
  const sign = (
    nonce: string,
    overrides: Record<string, unknown> = {},
    key = privateKey,
  ) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: issuer,
      aud: clientId,
      sub: "student-123",
      iat: now,
      exp: now + 120,
      nonce,
      ...overrides,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(key);
  };
  async function call(
    path: string,
    expected: number,
    body?: unknown,
    token?: string,
    cookie?: string,
    method = body ? "POST" : "GET",
  ) {
    const headers = new Headers();
    if (token) headers.set("authorization", "Bearer " + token);
    if (cookie) headers.set("cookie", cookie);
    const response = await handle(
      new Request(origin + "/api/v1" + path, {
        headers,
        method,
        body: body instanceof URLSearchParams ? body : JSON.stringify(body),
      }),
      pool,
    );
    assert.equal(
      response.status,
      expected,
      method + " " + path + " returned " + response.status,
    );
    return response;
  }
  await t.test(
    "OIDC discovery, code exchange, identity binding and challenge lifetime",
    async (t) => {
      delete process.env.OQ_OIDC_ISSUER;
      assert.deepEqual(await (await call("/auth/oidc", 200)).json(), {
        enabled: false,
      });
      await call("/auth/oidc/start", 503, { schoolCode: "maple" });
      const redirect = origin + "/sign-in";
      Object.assign(process.env, {
        OQ_OIDC_ISSUER: issuer,
        OQ_OIDC_CLIENT_ID: clientId,
        OQ_OIDC_CLIENT_SECRET: "synthetic",
        OQ_OIDC_REDIRECT_URI: redirect,
      });
      let query: URLSearchParams,
        overrides: Record<string, unknown> = {},
        exchanges = 0;
      t.mock.method(
        globalThis,
        "fetch",
        async (url: string, options: RequestInit) => {
          assert.equal(options.redirect, "error");
          if (url === issuer + "/.well-known/openid-configuration")
            return Response.json({
              issuer,
              authorization_endpoint: issuer + "/login",
              token_endpoint: issuer + "/token",
              jwks_uri: issuer + "/keys",
            });
          if (url === issuer + "/keys") return Response.json({ keys });
          assert.equal(url, issuer + "/token");
          const form = options.body as URLSearchParams;
          assert.equal(form.get("grant_type"), "authorization_code");
          assert.equal(form.get("redirect_uri"), redirect);
          assert.equal(
            digest(form.get("code_verifier")!).toString("base64url"),
            query.get("code_challenge"),
          );
          exchanges++;
          return Response.json({
            id_token: await sign(query.get("nonce")!, overrides),
          });
        },
      );
      const start = async () => {
        const res = await (
          await call("/auth/oidc/start", 200, { schoolCode: "maple" })
        ).json();
        const url = new URL(res.authorizationUrl);
        assert.equal(url.origin, issuer);
        assert(!url.href.includes(res.proof));
        query = url.searchParams;
        assert.equal(query.get("code_challenge_method"), "S256");
        assert.equal(query.get("scope"), "openid");
        return {
          code: "one-time",
          state: query.get("state"),
          proof: res.proof,
        };
      };
      const path = "/admin/people/" + student + "/oidc",
        link = { subject: "student-123" },
        finish = "/auth/oidc/finish";
      await call(path, 403, link, instructor.token, undefined, "PUT");
      await call(path, 204, link, staff, undefined, "PUT");
      await call(path, 409, { subject: "other" }, staff, undefined, "PUT");
      await call(
        "/admin/people/" + teacher + "/oidc",
        409,
        link,
        staff,
        undefined,
        "PUT",
      );
      const cmd = await start();
      await call(finish, 401, { ...cmd, proof: "x".repeat(43) });
      assert.equal(exchanges, 0);
      const login = await (await call(finish, 200, cmd)).json();
      assert.equal(login.personId, student);
      await call("/me", 200, undefined, login.token);
      await call(finish, 401, cmd);
      const expired = await start();
      await db.execute(
        "UPDATE oidc_login SET expires_at=now()-interval '1 hour'",
      );
      await call(finish, 401, expired);
      assert.equal(exchanges, 1);
      for (overrides of [
        { iss: "wrong" },
        { nonce: "wrong" },
        { exp: 10 },
        { aud: "wrong" },
        { sub: "unlinked" },
        { aud: [clientId, "extra"] },
        { azp: "wrong" },
      ]) {
        const invalid = await start();
        await call(finish, 401, invalid);
        await call(finish, 401, invalid);
      }
      assert.equal(exchanges, 8);
      overrides = {};
      await call(path, 204, undefined, staff, undefined, "DELETE");
      await call("/me", 401, undefined, login.token);
      await call(finish, 401, await start());
    },
  );
  await t.test(
    "LTI browser and roster binding, signed claims, one-time handoff, revocation",
    async () => {
      const target = origin + "/api/v1/lti/launch",
        auth = issuer + "/login",
        player = origin + "/school/";
      const params = {
        iss: issuer,
        target_link_uri: target,
        client_id: clientId,
        login_hint: "student hint",
        lti_message_hint: "opaque",
        lti_deployment_id: "district",
      };
      const login = "/lti/login?" + new URLSearchParams(params);
      delete process.env.OQ_LTI_ISSUER;
      await call(login, 503);
      Object.assign(process.env, {
        OQ_LTI_SCHOOL_ID: school,
        OQ_LTI_ISSUER: issuer,
        OQ_LTI_CLIENT_ID: clientId,
        OQ_LTI_DEPLOYMENT_ID: "district",
        OQ_LTI_AUTH_URL: auth,
        OQ_LTI_LAUNCH_URL: target,
        OQ_LTI_PLAYER_URL: player,
        OQ_LTI_JWKS: JSON.stringify({ keys }),
      });
      for (const field of [
        "iss",
        "target_link_uri",
        "client_id",
        "lti_deployment_id",
      ])
        await call(
          "/lti/login?" + new URLSearchParams({ ...params, [field]: "wrong" }),
          401,
        );
      const root = "/classes/" + section;
      const assignment = async () => {
        const id = await db.fetchval(
          `INSERT INTO assessment_form(school_id,class_id,title,credential_id,request_key,request_hash) VALUES ($1,$2,'LMS demo',$3,$4,$5) RETURNING id`,
          school,
          section,
          instructor.id,
          randomUUID(),
          digest("demo"),
        );
        await db.execute(
          "INSERT INTO assessment_registration(school_id,class_id,assignment_id,learner_id) VALUES($1,$2,$3,$4)",
          school,
          section,
          id,
          student,
        );
        return id;
      };
      const task = await assignment(),
        otherTask = await assignment();
      const personPath = "/admin/people/" + student + "/lti",
        resource = root + "/assignments/" + task + "/lti";
      await call(
        personPath,
        403,
        { subject: "student-123" },
        instructor.token,
        undefined,
        "PUT",
      );
      await call(
        personPath,
        204,
        { subject: "student-123" },
        staff,
        undefined,
        "PUT",
      );
      await call(
        personPath,
        409,
        { subject: "other" },
        staff,
        undefined,
        "PUT",
      );
      await call(
        resource,
        204,
        { resourceLinkId: "resource-1" },
        instructor.token,
        undefined,
        "PUT",
      );
      await call(
        resource,
        409,
        { resourceLinkId: "resource-2" },
        instructor.token,
        undefined,
        "PUT",
      );
      await call(
        root + "/assignments/" + otherTask + "/lti",
        409,
        { resourceLinkId: "resource-1" },
        instructor.token,
        undefined,
        "PUT",
      );
      const claim = "https://purl.imsglobal.org/spec/lti/claim/";
      const cookie = (r: Response) => r.headers.getSetCookie()[0].split(";")[0];
      const initiate = async (
        changes: Record<string, unknown> = {},
        key = privateKey,
        post = false,
      ) => {
        const response = post
          ? await call("/lti/login", 303, new URLSearchParams(params))
          : await call(login, 303);
        const url = new URL(response.headers.get("location")!);
        assert.equal(url.origin, issuer);
        assert.match(response.headers.getSetCookie()[0], /Secure/);
        const q = url.searchParams;
        assert.equal(q.get("response_mode"), "form_post");
        assert.equal(q.get("lti_message_hint"), "opaque");
        const token = await sign(
          q.get("nonce")!,
          {
            [claim + "message_type"]: "LtiResourceLinkRequest",
            [claim + "version"]: "1.3.0",
            [claim + "deployment_id"]: "district",
            [claim + "resource_link"]: { id: "resource-1" },
            [claim + "target_link_uri"]: target,
            [claim + "roles"]: [
              "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner",
            ],
            ...changes,
          },
          key,
        );
        const form = new URLSearchParams({
          state: q.get("state")!,
          id_token: token,
        });
        return (status: number, bound = true) =>
          call(
            "/lti/launch",
            status,
            form,
            undefined,
            bound ? cookie(response) : undefined,
          );
      };
      const redeem = async () => {
        const launch = await initiate(
          { aud: [clientId, "another"], azp: clientId },
          privateKey,
          true,
        );
        await launch(401, false);
        const resp = await launch(303);
        await launch(401);
        const location = resp.headers.get("location")!;
        assert(location.startsWith(player + "#lti="));
        assert.equal(resp.headers.getSetCookie().length, 2);
        const code = location.split("#lti=")[1];
        return (status: number, bound = true) =>
          call(
            "/lti/redeem",
            status,
            { code },
            undefined,
            bound ? cookie(resp) : undefined,
          );
      };
      for (const bad of [
        { iss: "wrong" },
        { aud: "wrong" },
        { aud: [clientId, "wrong"] },
        { azp: "wrong" },
        { sub: "unlinked" },
        { nonce: "wrong" },
        { iat: 0 },
        { exp: 1 },
        { [claim + "roles"]: [] },
        { [claim + "deployment_id"]: "other" },
        { [claim + "version"]: "1.0.0" },
        { [claim + "resource_link"]: { id: "other" } },
        { [claim + "target_link_uri"]: "wrong" },
        { [claim + "message_type"]: "LtiDeepLinkingRequest" },
      ]) {
        await (
          await initiate(bad)
        )(401);
      }
      const badSignature = await initiate(
        {},
        (await generateKeyPair("RS256")).privateKey,
      );
      await badSignature(401);
      assert.equal(await db.fetchval("SELECT count(*) FROM lti_handoff"), 0);
      const expired = await initiate();
      await db.execute(
        "UPDATE lti_challenge SET expires_at=now()-interval '1 second'",
      );
      await expired(401);
      const stale = await redeem();
      await db.execute(
        "UPDATE lti_handoff SET expires_at=now()-interval '1 second'",
      );
      await stale(401);
      const get = await redeem();
      await get(401, false);
      const grant = await (await get(200)).json();
      await get(401);
      assert.equal(grant.assignmentId, task);
      assert.equal(grant.personId, student);
      assert.equal(grant.classId, section);
      const list = await (
        await call(root + "/practice", 200, undefined, grant.token)
      ).json();
      assert.deepEqual(
        list.data.map((x: any) => x.id),
        [task],
      );
      await call(root + "/practice/" + otherTask, 404, undefined, grant.token);
      await call(
        resource,
        204,
        undefined,
        instructor.token,
        undefined,
        "DELETE",
      );
      await call("/me", 401, undefined, grant.token);
      await (
        await initiate()
      )(401);
      await call(
        resource,
        204,
        { resourceLinkId: "resource-1" },
        instructor.token,
        undefined,
        "PUT",
      );
      const another = await (await (await redeem())(200)).json();
      const unused = await redeem();
      await call(personPath, 204, undefined, staff, undefined, "DELETE");
      await unused(401);
      await call("/me", 401, undefined, another.token);
      process.env.OQ_LTI_PLAYER_URL = "https://other.example/";
      await call(login, 503);
    },
  );
});
