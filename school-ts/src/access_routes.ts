import {
  type Actor,
  type Context,
  fail,
  missing,
  present,
  same,
  page,
  contains,
  issue,
} from "./core.ts";

export async function identity(a: Actor): Promise<any> {
  const account = await a.db.fetchrow(
    `SELECT c.school_id AS "schoolId",person_id AS "personId",
        p.role,c.id AS "credentialId",agent_name AS "agentName",expires_at AS "expiresAt"
        FROM credential c JOIN person p ON p.id=c.person_id WHERE c.id=$1`,
    a.credential,
  );
  account.role = a.role;
  if (a.agent === null && a.role !== "student" && process.env.OQ_PUBLIC_ORIGIN)
    account.connectorUrl = process.env.OQ_PUBLIC_ORIGIN + "/mcp";
  if (a.agent === null && a.role === "teacher")
    account.agentIdsOnly = await a.db.fetchval(
      "SELECT agent_ids_only FROM organization WHERE id=$1",
      a.school,
    );
  return account;
}
export async function classes(
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    `SELECT id,title,subject,CASE WHEN $4 THEN (
          SELECT count(*) FROM organization_person_role m
          JOIN person p ON p.id=m.person_id AND p.active
          WHERE m.school_id=c.school_id AND m.class_id=c.id AND m.role='student' AND m.active
        ) END AS "learnerCount" FROM course_section c WHERE school_id=$1 AND archived_at IS NULL
        AND ($2 OR EXISTS (SELECT 1 FROM organization_person_role m
             WHERE m.class_id=c.id AND m.person_id=$3 AND m.active))
        AND ($5::uuid IS NULL OR id>$5) AND ($7::uuid IS NULL OR c.id=$7) ORDER BY id LIMIT $6`,
    a.school,
    same(a.role, "admin"),
    a.person,
    !same(a.role, "student"),
    cursor,
    limit + 1,
    a.bound_class,
  );
  return page(rows, limit);
}
export async function teachers(
  a: Actor,
  classId: string,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  a.require("admin");
  if (present(classId)) {
    await a.check_class(classId);
  }
  rows = await a.db.fetch(
    `SELECT id,display_name AS "displayName" FROM person p
        WHERE school_id=$1 AND active AND (role='teacher' OR (role='admin' AND EXISTS
          (SELECT 1 FROM organization_person_role t WHERE t.person_id=p.id AND t.active AND t.role='teacher'))) AND ($2::uuid IS NULL OR
        EXISTS (SELECT 1 FROM organization_person_role m WHERE m.person_id=p.id
          AND m.class_id=$2 AND m.active)) AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4`,
    a.school,
    classId,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
async function set_class(
  a: Actor,
  class_id: any,
  teacher_id: any,
  active: any,
): Promise<any> {
  a.require("admin");
  a.resource = teacher_id;
  if (
    present(
      !present(
        await a.db.fetchval(
          `SELECT id FROM person WHERE id=$1 AND school_id=$2
       AND active AND role IN ('admin','teacher') FOR SHARE`,
          teacher_id,
          a.school,
        ),
      ),
    )
  ) {
    missing();
  }
  await a.db.execute(
    `INSERT INTO organization_person_role(school_id,class_id,person_id,role,active)
        VALUES ($1,$2,$3,'teacher',$4)
        ON CONFLICT(class_id,person_id) DO UPDATE SET active=excluded.active`,
    a.school,
    class_id,
    teacher_id,
    active,
  );
  return null;
}
export async function add_teacher(
  classId: string,
  teacherId: string,
  a: Actor,
): Promise<any> {
  return await set_class(a, classId, teacherId, true);
}
export async function remove_teacher(
  classId: string,
  teacherId: string,
  a: Actor,
): Promise<any> {
  return await set_class(a, classId, teacherId, false);
}
function personal_staff(a: Actor): any {
  if (present(a.agent != null || !contains(["teacher", "admin"], a.role))) {
    fail(403, "Agent connections require a personal staff account");
  }
}
export async function approve_agent(cmd: any, a: Actor): Promise<any> {
  let grant: any;
  personal_staff(a);
  grant = await issue(
    a.db,
    a.school,
    a.person,
    cmd.validHours,
    cmd.agentName.trim(),
    a.role,
  );
  a.resource = grant.id;
  return grant;
}
export async function connections(
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  personal_staff(a);
  rows = await a.db.fetch(
    `SELECT id,delegated_role AS role,agent_name AS "agentName",expires_at AS "expiresAt"
        FROM credential WHERE person_id=$1 AND school_id=$2 AND agent_name IS NOT NULL
        AND revoked_at IS NULL AND expires_at>now() AND ($3::uuid IS NULL OR id>$3)
        ORDER BY id LIMIT $4`,
    a.person,
    a.school,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
export async function disconnect(agentId: any, a: Actor): Promise<any> {
  let found: any;
  personal_staff(a);
  a.resource = agentId;
  found = await a.db.fetchval(
    `UPDATE credential SET revoked_at=coalesce(revoked_at,now())
        WHERE id=$1 AND person_id=$2 AND school_id=$3 AND agent_name IS NOT NULL RETURNING id`,
    agentId,
    a.person,
    a.school,
  );
  if (!present(found)) {
    missing();
  }
  return null;
}
export async function learners(
  classId: string,
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    `SELECT p.id,display_name AS "displayName" FROM person p
        JOIN organization_person_role m ON m.person_id=p.id AND m.active
        WHERE m.class_id=$1 AND p.school_id=$2 AND p.active AND p.role='student'
        AND ($3::uuid IS NULL OR p.id>$3) ORDER BY p.id LIMIT $4`,
    classId,
    a.school,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
export async function activity(
  classId: string,
  a: Actor,
  cursor: any,
  limit: number,
): Promise<any> {
  let rows: any;
  rows = await a.db.fetch(
    `SELECT e.id,e.request_id AS "requestId",e.occurred_at AS "occurredAt",
        c.person_id AS "teacherId",c.agent_name AS "agentName",e.credential_id AS "credentialId",
        e.action,e.resource_id AS "resourceId",e.outcome FROM audit_event e
        JOIN credential c ON c.id=e.credential_id JOIN person p ON p.id=c.person_id
        WHERE e.class_id=$1 AND e.school_id=$2 AND e.id>$3 AND e.outcome BETWEEN 200 AND 299
        AND p.class_role='teacher' AND e.action IN ('assign','edit_assignment')
        ORDER BY e.id LIMIT $4`,
    classId,
    a.school,
    cursor,
    limit + 1,
  );
  return page(rows, limit);
}
