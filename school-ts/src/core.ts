import { randomBytes, createHash, randomInt, scrypt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import pg, { type PoolClient } from "pg";

pg.types.setTypeParser(20, (value) => Number(value));
export function database(url: string) {
  if (!url) throw new Error("Configure a PostgreSQL connection");
  const db = new URL(url);
  const schema = db.searchParams.get("search_path");
  const local = db.searchParams.get("host");
  let connection: pg.PoolConfig = { connectionString: url };
  if (local?.startsWith("/"))
    connection = {
      host: local,
      user: db.searchParams.get("user")!,
      database: db.pathname.slice(1),
    };
  if (schema && /^oq_test_[a-f0-9]+$/.test(schema))
    connection.options = "-c search_path=" + schema;
  const pool = new pg.Pool({
    ...connection,
    connectionTimeoutMillis: 10000,
    max: 8,
    idleTimeoutMillis: 15000,
    allowExitOnIdle: true,
  });
  pool.on("error", () => console.error("Postgres pool connection closed"));
  return pool;
}
export class DB {
  constructor(public client: PoolClient) {}
  async fetch(sql: string, ...args: any[]): Promise<any[]> {
    return (await this.client.query(sql, args)).rows;
  }
  async fetchrow(sql: string, ...args: any[]): Promise<any> {
    return (await this.fetch(sql, ...args))[0] ?? null;
  }
  async fetchval(sql: string, ...args: any[]): Promise<any> {
    let row = await this.fetchrow(sql, ...args);
    return row ? Object.values(row)[0] : null;
  }
  async execute(sql: string, ...args: any[]) {
    const r = await this.client.query(sql, args);
    return r.command + " " + r.rowCount;
  }
  async executemany(sql: string, params: any[][]) {
    for (const args of params) await this.execute(sql, ...args);
  }
}
export type Context = {
  outsideLoginTransaction?: <T>(work: () => Promise<T>) => Promise<T>;
  browser?: ReturnType<typeof import("./browser.ts").schoolBrowser>;
  op: string;
  db: DB;
  a: Actor;
  cmd: any;
  p: Record<string, any>;
  req: Request;
  status: number;
  id: string;
  ip: string;
};
export function fail(
  status: number,
  detail = "Invalid request. Check the field types and required values.",
): never {
  throw Object.assign(new Error(detail), { status });
}
export function missing(): never {
  return fail(404, "Resource not found in your current class or school");
}
export const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest();
export const randomToken = (length = 32) =>
  randomBytes(length).toString("base64url");
export const choice = (list: any) => list[randomInt(list.length)];
export async function hash_secret(secret: string, salt: Buffer | null = null) {
  const bytes = salt ?? randomBytes(16);
  const hash = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      secret.normalize("NFC"),
      bytes,
      32,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
  return [bytes, hash];
}
export async function issue(
  db: DB,
  school: string,
  person: string,
  hours: number,
  name: string | null = null,
  delegatedRole: string | null = null,
  namespace = "",
) {
  const token = randomToken();
  const result = await db.fetchrow(
    'INSERT INTO credential(school_id,person_id,digest,agent_name,expires_at,delegated_role) VALUES($1,$2,$3,$4,now()+make_interval(hours=>$5),$6) RETURNING id,agent_name AS "agentName",expires_at AS "expiresAt"',
    school,
    person,
    digest(namespace + token),
    name,
    hours,
    delegatedRole,
  );
  return { ...result, token };
}
export class Actor {
  resource: string | null = null;
  constructor(
    public db: DB,
    public school: string,
    public person: string,
    public role: string,
    public credential: string,
    public agent: string | null,
    public bound_class: string | null,
    public bound_assignment: string | null,
    public idsOnly = false,
  ) {}
  require(role: string, personal = false) {
    if (this.role !== role || (personal && this.agent != null))
      fail(
        403,
        "This operation requires a different role or a personal credential",
      );
  }
  async check_class(id: string) {
    if (this.bound_class && this.bound_class !== id) missing();
    const allowed =
      this.role === "admin"
        ? await this.db.fetchval(
            "SELECT id FROM course_section WHERE school_id=$1 AND id=$2 FOR SHARE",
            this.school,
            id,
          )
        : await this.db.fetchval(
            "SELECT class_id FROM organization_person_role WHERE school_id=$1 AND class_id=$2 AND person_id=$3 AND active FOR SHARE",
            this.school,
            id,
            this.person,
          );
    if (!allowed) missing();
  }
  async require_student(id: string, learner: string) {
    if (
      !(await this.db.fetchval(
        "SELECT m.person_id FROM organization_person_role m JOIN person p ON p.id=m.person_id WHERE m.school_id=$1 AND class_id=$2 AND person_id=$3 AND m.role='student' AND m.active AND p.active FOR SHARE OF p,m",
        this.school,
        id,
        learner,
      ))
    )
      missing();
  }
}
export async function teaching(a: Actor) {
  a.require("teacher");
  if (
    !(await a.db.fetchval(
      "SELECT 1 FROM organization_person_role WHERE school_id=$1 AND person_id=$2 AND active LIMIT 1 FOR SHARE",
      a.school,
      a.person,
    ))
  )
    fail(403, "No assigned classes");
  return a;
}
export async function authenticate(
  req: Request,
  db: DB,
  resource: string | null = null,
  browserSecret?: string | null,
) {
  const token =
    browserSecret ??
    /^Bearer ([^\s]{1,512})$/i.exec(
      req.headers.get("authorization") || "",
    )?.[1];
  const row =
    token &&
    (await db.fetchrow(
      "SELECT c.school_id,c.person_id,coalesce(c.delegated_role,p.role) AS role,c.id,c.agent_name,c.bound_class_id,c.bound_assignment_id,o.agent_ids_only FROM credential c JOIN person p ON p.id=c.person_id JOIN organization o ON o.id=c.school_id WHERE c.digest=$1 AND c.mcp_resource IS NOT DISTINCT FROM $2::text AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp() AND p.active AND (c.delegated_role IS DISTINCT FROM 'admin' OR p.role='admin') AND (c.agent_name IS NULL OR p.role IN ('teacher','admin')) AND (c.bound_class_id IS NULL OR EXISTS(SELECT 1 FROM organization_person_role m WHERE m.person_id=p.id AND m.class_id=c.bound_class_id AND m.active AND m.role='student')) FOR SHARE OF c,p",
      digest(token),
      resource,
    ));
  if (!row) fail(401, "Sign in again or reconnect the agent");
  // Only a personal admin session can opt into its restricted teacher view.
  // A delegated credential cannot switch roles, even with a forged header.
  if (
    row.agent_name === null &&
    row.role === "admin" &&
    req.headers.get("X-Open-Quiz-Role") === "teacher"
  ) {
    if (
      !(await db.fetchval(
        "SELECT 1 FROM organization_person_role WHERE school_id=$1 AND person_id=$2 AND role='teacher' AND active LIMIT 1 FOR SHARE",
        row.school_id,
        row.person_id,
      ))
    )
      fail(403, "Ask an administrator to assign you to a class first.");
    row.role = "teacher";
  }
  return new Actor(
    db,
    row.school_id,
    row.person_id,
    row.role,
    row.id,
    row.agent_name,
    row.bound_class_id,
    row.bound_assignment_id,
    row.agent_name !== null && row.agent_ids_only,
  );
}
export const page = (rows: any[], limit: number, key = "id") => ({
  data: rows.slice(0, limit),
  nextCursor: rows.length > limit ? String(rows[limit - 1][key]) : null,
});
export const isObject = (x: any) =>
  !!x && typeof x === "object" && !Array.isArray(x);
export const same = isDeepStrictEqual;
export const lengthOf = (x: any) => x?.length ?? Object.keys(x ?? {}).length;
export const present = (x: any): boolean =>
  Boolean(x) && (!Array.isArray(x) || x.length > 0);
export const contains = (x: any, y: any) =>
  Array.isArray(x) || typeof x === "string"
    ? x.includes(y)
    : Object.hasOwn(x, y);
export const some = (x: any[]) => x.some(present);
export const every = (x: any[]) => x.every(present);
export const sum = (x: any[]) => x.reduce((acc, n) => acc + Number(n), 0);
export const unique = (x: any[] = []) => [...new Set(x)];
export const toList = (x: any) => (Array.isArray(x) ? x : Object.keys(x));
export const enumerate = (x: any[], start = 0) =>
  x.map((v, i) => [i + start, v]);
export const range = (n: number) => Array.from({ length: n }, (_, i) => i);
export function project(
  x: any,
  exclude: string[] = [],
  include: string[] | null = null,
) {
  return Object.fromEntries(
    (include ?? Object.keys(x))
      .filter((k) => !exclude.includes(k))
      .map((k) => [k, x[k] ?? null]),
  );
}
