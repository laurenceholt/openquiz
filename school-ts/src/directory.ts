import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  page,
} from "./core.ts";
import { revoke } from "./local_identity.ts";
export async function school_profile(a: Actor): Promise<any> {
  a.require("admin");
  return await a.db.fetchrow(
    'SELECT id,name,login_code AS "schoolCode" FROM organization WHERE id=$1',
    a.school,
  );
}
export async function update_school(a: Actor, cmd: any): Promise<any> {
  a.require("admin", cmd.schoolCode != null);
  a.resource = a.school;
  try {
    return await a.db.fetchrow(
      `UPDATE organization SET name=coalesce($2,name),
            login_code=coalesce($3,login_code) WHERE id=$1 RETURNING id,name,login_code AS "schoolCode" `,
      a.school,
      cmd.name,
      cmd.schoolCode,
    );
  } catch (exc: any) {
    if (exc.code !== "23505") throw exc;
    fail(409, "School code unavailable");
  }
}
const _PERSON =
  'p.id,p.display_name AS "displayName",p.role,p.external_id AS "externalId",p.google_id AS "googleId",p.active';
const _MEMBER = _PERSON.replace("p.role", "m.role");
const _CLASS =
  'c.id,c.title,c.subject,c.external_id AS "externalId",c.google_id AS "googleId"';
export async function list_people(
  a: Actor,
  role: any,
  active: any,
  externalId: any,
  googleId: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  a.require("admin");
  rows = await a.db.fetch(
    `SELECT ${_PERSON} FROM person p WHERE p.school_id=$1 AND p.role!='admin'
        AND ($2::text IS NULL OR p.role=$2) AND ($3::bool IS NULL OR p.active=$3)
        AND ($4::text IS NULL OR p.external_id=$4) AND ($5::uuid IS NULL OR p.id>$5) AND ($7::text IS NULL OR p.google_id=$7)
        ORDER BY p.id LIMIT $6`,
    a.school,
    role,
    active,
    externalId,
    cursor,
    limit + 1,
    googleId,
  );
  return page(rows, limit);
}
export async function create_person(a: Actor, cmd: any): Promise<any> {
  let row: any;
  a.require("admin");
  row = await a.db.fetchrow(
    `INSERT INTO person AS p(school_id,display_name,role,external_id)
        VALUES($1,$2,$3,$4) ON CONFLICT(school_id,external_id) DO NOTHING RETURNING ${_PERSON}`,
    a.school,
    cmd.displayName,
    cmd.role,
    cmd.externalId,
  );
  if (!present(row)) {
    row = await a.db.fetchrow(
      `SELECT ${_PERSON} FROM person p WHERE p.school_id=$1 AND p.external_id=$2
            AND p.role=$3 AND p.display_name=$4 FOR SHARE`,
      a.school,
      cmd.externalId,
      cmd.role,
      cmd.displayName,
    );
    if (!present(row)) {
      fail(
        409,
        "External ID already belongs to another record. Review before updating.",
      );
    }
  }
  a.resource = row.id;
  return row;
}
export async function update_person(
  a: Actor,
  personId: string,
  cmd: any,
): Promise<any> {
  let row: any;
  a.require("admin");
  a.resource = personId;
  row = await a.db.fetchrow(
    `UPDATE person AS p SET display_name=coalesce($3,p.display_name),
        active=coalesce($4,p.active) WHERE p.school_id=$1 AND p.id=$2 AND p.role!='admin'
        RETURNING ${_PERSON}`,
    a.school,
    personId,
    cmd.displayName,
    cmd.active,
  );
  if (!present(row)) {
    missing();
  }
  if (!present(row.active)) {
    await a.db.execute(
      "UPDATE organization_person_role SET active=false WHERE person_id=$1",
      personId,
    );
    await a.db.execute("DELETE FROM learner_card WHERE person_id=$1", personId);
    await a.db.execute(
      "DELETE FROM oidc_identity WHERE person_id=$1",
      personId,
    );
    await a.db.execute(
      "DELETE FROM local_account WHERE person_id=$1",
      personId,
    );
    await revoke(a.db, personId);
  }
  return row;
}
export async function directory_classes(
  a: Actor,
  externalId: any,
  googleId: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let records: any;
  a.require("admin");
  records = await a.db.fetch(
    `SELECT ${_CLASS} FROM course_section c WHERE c.school_id=$1 AND c.archived_at IS NULL
        AND ($2::text IS NULL OR c.external_id=$2) AND ($3::uuid IS NULL OR c.id>$3) AND ($5::text IS NULL OR c.google_id=$5)
        ORDER BY c.id LIMIT $4`,
    a.school,
    externalId,
    cursor,
    limit + 1,
    googleId,
  );
  return page(records, limit);
}
export async function create_class(a: Actor, cmd: any): Promise<any> {
  let row: any;
  a.require("admin");
  row = await a.db.fetchrow(
    `INSERT INTO course_section AS c(school_id,title,subject,external_id)
        VALUES($1,$2,$3,$4) ON CONFLICT(school_id,external_id) WHERE archived_at IS NULL DO NOTHING RETURNING ${_CLASS}`,
    a.school,
    cmd.title,
    cmd.subject,
    cmd.externalId,
  );
  if (!present(row)) {
    row = await a.db.fetchrow(
      `SELECT ${_CLASS} FROM course_section c WHERE c.school_id=$1 AND c.archived_at IS NULL AND c.external_id=$2
            AND c.title=$3 AND c.subject=$4 FOR SHARE`,
      a.school,
      cmd.externalId,
      cmd.title,
      cmd.subject,
    );
    if (!present(row)) {
      fail(409, "External ID already belongs to a different class");
    }
  }
  a.resource = row.id;
  return row;
}
export async function update_class(
  a: Actor,
  classId: string,
  cmd: any,
): Promise<any> {
  a.require("admin");
  a.resource = classId;
  return await a.db.fetchrow(
    `UPDATE course_section AS c SET title=$3,subject=$4
        WHERE c.school_id=$1 AND c.id=$2 RETURNING ${_CLASS}`,
    a.school,
    classId,
    cmd.title,
    cmd.subject,
  );
}
export async function class_roster(
  a: Actor,
  classId: string,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  a.require("admin");
  rows = await a.db.fetch(
    `SELECT ${_MEMBER} FROM person p
        JOIN organization_person_role m ON m.person_id=p.id
        WHERE p.school_id=$1 AND m.class_id=$2 AND m.active AND p.active
        AND ($3::uuid IS NULL OR p.id>$3) ORDER BY p.id LIMIT $4`,
    a.school,
    classId,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
async function set_learner(
  a: Actor,
  section: any,
  learner: any,
  active: any,
): Promise<any> {
  a.require("admin");
  a.resource = learner;
  if (
    present(
      !present(
        await a.db.fetchval(
          `SELECT id FROM person
        WHERE school_id=$1 AND id=$2 AND active AND role='student' FOR SHARE`,
          a.school,
          learner,
        ),
      ),
    )
  ) {
    missing();
  }
  await a.db.execute(
    `INSERT INTO organization_person_role(school_id,class_id,person_id,role,active)
        VALUES($1,$2,$3,'student',$4) ON CONFLICT(class_id,person_id) DO UPDATE SET active=excluded.active,
          declined_move_for=CASE WHEN organization_person_role.active AND excluded.active
            THEN organization_person_role.declined_move_for END`,
    a.school,
    section,
    learner,
    active,
  );
  if (!present(active)) {
    // Keep the card tied to a current enrollment, even when its issuing class ends.
    const remaining = await a.db.fetchval(
      "SELECT class_id FROM organization_person_role WHERE school_id=$1 AND person_id=$2 AND role='student' AND active ORDER BY class_id LIMIT 1",
      a.school,
      learner,
    );
    if (remaining)
      await a.db.execute(
        "UPDATE learner_card SET class_id=$3 WHERE class_id=$1 AND person_id=$2 AND school_wide",
        section,
        learner,
        remaining,
      );
    else
      await a.db.execute(
        "UPDATE credential SET revoked_at=now() WHERE person_id=$1 AND school_card AND revoked_at IS NULL",
        learner,
      );
    await a.db.execute(
      "DELETE FROM learner_card WHERE class_id=$1 AND person_id=$2",
      section,
      learner,
    );
    await revoke(a.db, learner, section);
  }
  return null;
}
export async function enroll_learner(
  a: Actor,
  classId: string,
  learnerId: string,
): Promise<any> {
  return await set_learner(a, classId, learnerId, true);
}
export async function withdraw_learner(
  a: Actor,
  classId: string,
  learnerId: string,
): Promise<any> {
  return await set_learner(a, classId, learnerId, false);
}
export async function admin_activity(
  a: Actor,
  personId: string,
  role: any,
  delegated: any,
  agentName: any,
  action: any,
  classId: string,
  requestId: any,
  outcome: any,
  start: any,
  until: any,
  cursor: any,
  limit: number,
): Promise<any> {
  let events: any;
  a.require("admin");
  if (present(start && until && start >= until)) {
    fail(422, "The end must follow the start");
  }
  events = await a.db.fetch(
    `SELECT e.id,e.occurred_at AS "occurredAt",c.person_id AS "personId",p.role,
        (c.agent_name IS NOT NULL) AS delegated,c.agent_name AS "agentName",e.action,
        e.class_id AS "classId",
        CASE WHEN e.action NOT IN ('approve_agent','disconnect') THEN e.resource_id END AS "resourceId",
        e.outcome,e.request_id AS "requestId"
        FROM audit_event e JOIN credential c ON c.id=e.credential_id JOIN person p ON p.id=c.person_id
        WHERE e.school_id=$1 AND e.id>$2
        AND ($3::uuid IS NULL OR c.person_id=$3)
        AND ($4::text IS NULL OR p.role=$4)
        AND ($5::bool IS NULL OR (c.agent_name IS NOT NULL)=$5)
        AND ($6::text IS NULL OR c.agent_name=$6)
        AND (($7::text IS NULL AND e.action!='admin_activity') OR e.action=$7)
        AND ($8::uuid IS NULL OR e.class_id=$8)
        AND ($9::uuid IS NULL OR e.request_id=$9)
        AND ($10::int IS NULL OR e.outcome=$10)
        AND ($11::timestamptz IS NULL OR e.occurred_at >= $11)
        AND ($12::timestamptz IS NULL OR e.occurred_at < $12)
        ORDER BY e.id LIMIT $13`,
    a.school,
    cursor,
    personId,
    role,
    delegated,
    agentName,
    action,
    classId,
    requestId,
    outcome,
    start,
    until,
    limit + 1,
  );
  return page(events, limit);
}
