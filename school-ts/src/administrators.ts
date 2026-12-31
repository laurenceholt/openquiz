import { type Context, fail, missing } from "./core.ts";
import { reset_staff, revoke } from "./local_identity.ts";
import { classParam, endpoint } from "./onboarding.ts";
import contract from "../../docs/openapi.json" with { type: "json" };

const path = "/api/v1/admin/administrators";
export const adminPaths = {
  [path]: {
    get: endpoint("administrators", "Review administrator access", null),
    post: endpoint(
      "invite_administrator",
      "Issue one private administrator invitation",
      {
        displayName: { type: "string", maxLength: 120, pattern: "\\S" },
        username: contract.components.schemas.Login.properties.username,
      },
      201,
    ),
  },
  [path + "/{personId}"]: {
    delete: endpoint(
      "remove_administrator",
      "Remove another administrator and revoke access",
      null,
      204,
      true,
      [{ ...classParam, name: "personId" }],
    ),
  },
};

export async function administrators({ a, cmd, p, db, op }: Context) {
  a.require("admin", true);
  if (op === "administrators")
    return {
      data: await db.fetch(
        `SELECT p.id,p.display_name AS "displayName",p.id=$2 AS self,
      CASE WHEN l.activation_hash IS NULL THEN 'active' WHEN l.activation_until>now() THEN 'invited' ELSE 'expired' END AS state
      FROM person p LEFT JOIN local_account l ON l.person_id=p.id
      WHERE p.school_id=$1 AND p.role='admin' AND p.active ORDER BY p.id`,
        a.school,
        a.person,
      ),
    };
  if (op === "invite_administrator") {
    const id = await db.fetchval(
      "INSERT INTO person(school_id,display_name,role) VALUES($1,$2,'admin') RETURNING id",
      a.school,
      cmd.displayName,
    );
    return {
      id,
      displayName: cmd.displayName,
      ...(await reset_staff(a, id, cmd, "admin")),
    };
  }
  // Only another authenticated administrator can remove access. An unused
  // invitation therefore never counts as a replacement for the last login.
  if (p.personId === a.person)
    fail(409, "Another signed-in administrator must remove you.");
  if (
    !(await db.fetchval(
      "UPDATE person SET active=false WHERE school_id=$1 AND id=$2 AND id<>$3 AND role='admin' AND active RETURNING id",
      a.school,
      p.personId,
      a.person,
    ))
  )
    missing();
  a.resource = p.personId;
  await db.execute(
    "UPDATE organization_person_role SET active=false WHERE person_id=$1",
    p.personId,
  );
  await revoke(db, p.personId);
  await db.execute("DELETE FROM local_account WHERE person_id=$1", p.personId);
  await db.execute("DELETE FROM oidc_identity WHERE person_id=$1", p.personId);
  return null;
}
