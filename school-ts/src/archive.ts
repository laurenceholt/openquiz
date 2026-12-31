import { type Context, fail, missing } from "./core.ts";
import { classParam, endpoint } from "./onboarding.ts";

export const archivePaths = {
  "/api/v1/admin/archived-classes": {
    get: endpoint(
      "archived_classes",
      "List archived classes for history or reopening",
      null,
    ),
  },
  "/api/v1/admin/classes/{classId}/archive": {
    put: endpoint(
      "set_class_archive",
      "Archive or reopen a class while retaining its roster and work",
      { archived: { type: "boolean" } },
      200,
      true,
      [classParam],
    ),
  },
};
export async function archive({ a, op, db, p, cmd }: Context) {
  a.require("admin");
  if (op === "archived_classes")
    return {
      data: await db.fetch(
        'SELECT id,title,subject,archived_at AS "archivedAt" FROM course_section WHERE school_id=$1 AND archived_at IS NOT NULL ORDER BY archived_at DESC,id',
        a.school,
      ),
    };
  a.resource = p.classId;
  // Admin writes are serialized by school. Don't merge with a newer roster
  // that reuses an ID when reopening a class.
  if (
    !cmd.archived &&
    (await db.fetchval(
      `SELECT 1 FROM course_section c JOIN course_section current ON current.school_id=c.school_id AND current.id<>c.id
    AND (current.external_id=c.external_id OR current.google_id=c.google_id)
    WHERE c.school_id=$1 AND c.id=$2 AND current.archived_at IS NULL`,
      a.school,
      p.classId,
    ))
  )
    fail(
      409,
      "Another open class uses this roster ID. Archive it first to reopen this class.",
    );
  const row = await db.fetchrow(
    `UPDATE course_section SET archived_at=CASE WHEN $3 THEN coalesce(archived_at,clock_timestamp()) END
     WHERE school_id=$1 AND id=$2 RETURNING id,archived_at AS "archivedAt"`,
    a.school,
    p.classId,
    cmd.archived,
  );
  if (!row) missing();
  return row;
}
