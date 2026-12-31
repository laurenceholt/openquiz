import { check, valid, uuid, one, rows, page, digest, secret, role, audit, member } from "./db.mjs";
import { classroom, studentControl } from "./delivery.mjs";
import { catalog, unpack } from "./catalog.mjs";
import { assignments, practice, submit, followUp } from "./assignments.mjs";
import { pair, unpair } from "./devices.mjs";

async function directory(db, a, method, parts, q) {
  role(a, "admin", true);
  if (method === "GET" && parts[1] === "teachers") {
    const section = q("classId");
    if (section) valid(uuid(section));
    return page(
      await rows(
        db,
        `SELECT p.id,display_name AS "displayName" FROM person p
      WHERE p.school_id=$1 AND active AND role='teacher' AND ($2::uuid IS NULL OR EXISTS
        (SELECT FROM organization_person_role m WHERE m.person_id=p.id AND m.class_id=$2 AND m.active))`,
        [a.school, section],
      ),
    );
  }
  const [, category, section, people, teacher] = parts;
  check(
    category === "classes" &&
      people === "teachers" &&
      uuid(section) &&
      uuid(teacher) &&
      ["PUT", "DELETE"].includes(method),
  );
  const enabled = method === "PUT";
  check(
    await one(
      db,
      `INSERT INTO organization_person_role(school_id,class_id,person_id,role,active)
    SELECT c.school_id,c.id,p.id,p.role,$4 FROM course_section c JOIN person p ON c.school_id=p.school_id
    WHERE c.school_id=$1 AND c.id=$2 AND p.id=$3 AND p.role='teacher' AND p.active
    ON CONFLICT(class_id,person_id) DO UPDATE SET active=EXCLUDED.active RETURNING class_id`,
      [a.school, section, teacher, enabled],
    ),
  );
  if (!enabled)
    await db.query(
      `UPDATE demo_phone SET code_digest=NULL,code_until=NULL
    WHERE school_id=$1 AND class_id=$2 AND issuer_id=$3`,
      [a.school, section, teacher],
    );
  await audit(db, a, section, enabled ? "add_teacher" : "remove_teacher", teacher);
  return { ok: true };
}
async function agents(db, a, method, id, body) {
  role(a, "teacher", true);
  const args = [a.school, a.id];
  if (method === "GET")
    return page(
      await rows(
        db,
        `SELECT id,agent_name AS "agentName",expires_at AS "expiresAt"
    FROM credential WHERE school_id=$1 AND person_id=$2 AND agent_name IS NOT NULL AND revoked_at IS NULL AND expires_at>now()`,
        args,
      ),
    );
  if (method === "DELETE" && uuid(id)) {
    check(
      await one(
        db,
        `UPDATE credential SET revoked_at=now()
      WHERE school_id=$1 AND person_id=$2 AND id=$3 AND agent_name IS NOT NULL RETURNING id`,
        [...args, id],
      ),
    );
    await audit(db, a, null, "disconnect_agent", id);
    return { ok: true };
  }
  check(method === "POST" && !id, 405);
  valid(body.agentName === "Practice coach" && body.validHours === 1);
  const token = secret();
  await db.query("SELECT 1 FROM person WHERE id=$1 FOR NO KEY UPDATE", [a.id]);
  check(
    !(await one(
      db,
      `SELECT id FROM credential WHERE school_id=$1 AND person_id=$2 AND agent_name=$3
    AND revoked_at IS NULL AND expires_at>now()`,
      [...args, body.agentName],
    )),
    409,
    "The coach is connected. Refresh to view access.",
  );
  const grant = await one(
    db,
    `INSERT INTO credential(school_id,person_id,digest,agent_name,expires_at)
    VALUES($1,$2,$3,$4,now()+interval '1 hour') RETURNING id,agent_name AS "agentName",expires_at AS "expiresAt"`,
    [...args, digest(token), body.agentName],
  );
  await audit(db, a, null, "approve_agent", grant.id, 201);
  return { ...grant, token };
}

async function bank(db, a, resource, id, q) {
  role(a, "teacher");
  check(
    await one(
      db,
      "SELECT 1 FROM organization_person_role WHERE person_id=$1 AND active LIMIT 1 FOR SHARE",
      [a.id],
    ),
  );
  if (id) valid(uuid(id));
  if (resource === "catalog") return catalog(db, id, q);
  if (resource === "items") {
    const assignment = q("assignmentId");
    if (assignment) valid(uuid(assignment));
    if (q("standardId")) valid(uuid(q("standardId")));
    const items = await rows(
      db,
      `SELECT i.id,i.family_id AS "familyId",i.subject,i.grade,i.item_type AS "itemType",i.stem,i.config,c.presentation,c.state,c.variant,i.catalog_id AS "catalogId",
      k.standard_id AS "primaryStandardId",k.release,d.code AS "standardCode",k.source_label AS "sourceLabel",COALESCE(c.review_status,k.review_status) AS "reviewStatus",
      ARRAY(SELECT d2.code FROM competency_def_association k2 JOIN competency_definition d2
            ON d2.release=k2.release AND d2.id=k2.standard_id WHERE k2.item_id=i.id ORDER BY k2.primary_alignment DESC) AS "standardCodes",i.rights
      FROM assessment_item i LEFT JOIN catalog_item c ON c.id=i.catalog_id JOIN competency_def_association k ON i.id=k.item_id AND k.primary_alignment JOIN competency_definition d ON d.id=k.standard_id AND d.release=k.release
      WHERE i.school_id=$1 AND i.published AND k.review_status IN ('approved','demo')
      AND ($2::uuid IS NULL OR i.id=$2) AND ($3::uuid IS NULL OR k.standard_id=$3)
      AND ($4::text IS NULL OR k.release=$4) AND ($5::text IS NULL OR i.grade=$5)
      AND ($2::uuid IS NOT NULL OR $6::uuid IS NOT NULL OR i.catalog_id IS NULL)
      AND ($6::uuid IS NULL OR EXISTS(SELECT FROM assessment_form_section_item s
        JOIN organization_person_role r ON s.class_id=r.class_id AND r.person_id=$7 AND r.active
        WHERE s.assignment_id=$6 AND s.item_id=i.id))
      ORDER BY i.family_id`,
      [a.school, id, q("standardId"), q("release"), q("grade"), assignment, a.id],
    );
    if (!id) return page(items.map(unpack));
    check(items.length);
    return unpack(items[0]);
  }
  const standards = await rows(
    db,
    `SELECT id,code,release,statement,license,attribution FROM competency_definition
    WHERE ($1::uuid IS NULL OR id=$1) AND ($2::text IS NULL OR code=$2) AND ($3::text IS NULL OR release=$3)`,
    [id, q("code"), q("release")],
  );
  if (!id) return page(standards);
  check(standards.length);
  const links = await rows(
    db,
    `SELECT s.id AS "targetId",s.code,
    CASE WHEN l.relation='buildsTowards' THEN 'hasPrerequisite' ELSE l.relation END AS relation
    FROM standard_link l JOIN competency_definition s ON s.release=l.release
    WHERE l.release=$2 AND ((l.origin=$1 AND l.relation='hasStandardAlignment' AND s.id=l.destination)
      OR (l.destination=$1 AND l.relation='buildsTowards' AND s.id=l.origin))`,
    [id, standards[0].release],
  );
  return { ...standards[0], links };
}

async function attempts(db, a, section, progress, q) {
  const ids = [q("learnerId"), q("standardId"), q("assignmentId")];
  valid(ids.every((i) => i === null || uuid(i)));
  if (ids[0]) await member(db, a, section, ids[0]);
  const list = await rows(
    db,
    `SELECT r.id,r.assignment_id AS "assignmentId",r.item_id AS "itemId",r.learner_id AS "learnerId",
    r.submitted_at AS "submittedAt",r.raw_answer AS answer,r.score_value=1 AS correct,r.attempt_number AS "attemptNumber",
    q.standard_id AS "standardId",i.family_id AS "familyId" FROM assessment_item_response r
    JOIN assessment_form_section_item q ON r.item_id=q.item_id AND r.assignment_id=q.assignment_id
    JOIN assessment_item i ON i.id=q.item_id
    JOIN organization_person_role m ON m.class_id=q.class_id AND m.person_id=r.learner_id AND m.active
    JOIN person p ON p.id=r.learner_id AND p.active
    WHERE q.school_id=$1 AND q.class_id=$2 AND ($3::uuid IS NULL OR r.learner_id=$3)
      AND ($4::uuid IS NULL OR q.standard_id=$4) AND ($5::uuid IS NULL OR r.assignment_id=$5)
    ORDER BY r.submitted_at,r.id`,
    [a.school, section, ...ids],
  );
  if (!progress) return page(list.reverse());
  const groups = new Map(),
    seen = new Set();
  for (const r of list) {
    const key = r.learnerId + "/" + r.standardId;
    const family = r.learnerId + "/" + r.assignmentId + "/" + r.familyId;
    if (seen.has(family)) continue;
    seen.add(family);
    const row = groups.get(key) || {
      learnerId: r.learnerId,
      standardId: r.standardId,
      firstAttempts: 0,
      firstCorrect: 0,
    };
    row.firstAttempts++;
    if (r.correct) row.firstCorrect++;
    groups.set(key, row);
  }
  return page([...groups.values()]);
}

// Browser subset of the v1 routes. Validate the session, class and enrollment
// against the database on every action, including those sent by the coach.
export async function route(db, a, url, method, body, key) {
  const q = (name) => url.searchParams.get(name);
  const parts = url.pathname.slice("/api/v1/".length).split("/");
  const [resource, section, action, id, child] = parts;
  const get = method === "GET";
  if (resource === "admin") return directory(db, a, method, parts, q);
  if (resource === "me" && section === "agents") return agents(db, a, method, action, body);
  if (get && ["items", "standards", "catalog"].includes(resource)) return bank(db, a, resource, section, q);
  check(resource === "classes");
  if (!section && get)
    return page(
      await rows(
        db,
        `SELECT c.id,c.title,c.subject,
    CASE WHEN $3!='student' THEN (SELECT count(*)::int FROM organization_person_role m JOIN person p ON p.id=m.person_id AND p.active
      WHERE m.class_id=c.id AND m.role='student' AND m.active) END AS "learnerCount" FROM course_section c
    WHERE c.school_id=$1 AND ($3='admin' OR EXISTS(SELECT 1 FROM organization_person_role WHERE class_id=c.id AND person_id=$2 AND active))
    ORDER BY c.title`,
        [a.school, a.id, a.role],
      ),
    );
  await member(db, a, section);
  if (action === "practice") {
    if (["start", "signals", "drafts"].includes(child))
      return studentControl(db, a, section, id, child, method, body, parts[5]);
    if (get && !child) return practice(db, a, section, id);
    check(method === "POST" && child === "responses", 405);
    return submit(db, a, section, id, body);
  }
  role(a, "teacher");
  if (action === "phone") {
    if (method === "POST" && !id) return pair(db, a, section, body, url.origin);
    if (method === "DELETE" && id) return unpair(db, a, section, id);
  }
  if (action === "assignments" && child) {
    if (["grid", "release-scores"].includes(child)) return classroom(db, a, section, id, child, method);
    check(get && child === "follow-up" && parts.length === 5);
    return followUp(db, a, section, id, q("learnerId"));
  }
  if (action === "assignments") return assignments(db, a, section, id, method, body, key, q("learnerId"));
  check(get, 405);
  if (action === "learners" && !id)
    return page(
      await rows(
        db,
        `SELECT p.id,p.display_name AS "displayName"
    FROM person p JOIN organization_person_role m ON p.id=m.person_id WHERE m.class_id=$1 AND m.active AND p.active
    AND p.role='student' ORDER BY p.display_name`,
        [section],
      ),
    );
  if (action === "attempts" || (action === "learners" && id === "progress"))
    return attempts(db, a, section, action === "learners", q);
  check(false);
}
