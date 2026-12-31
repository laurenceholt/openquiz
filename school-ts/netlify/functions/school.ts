import { getDatabase } from "@netlify/database";
import type { Pool } from "pg";
import { handle } from "../../src/server.ts";

let pool: Pool | undefined;
export default async function school(
  request: Request,
  context: { ip: string },
) {
  pool ??= getDatabase().pool as unknown as Pool;
  return handle(request, pool, context.ip);
}
export const config = {
  path: [
    "/api/v1/*",
    "/mcp",
    "/oauth/*",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
  ],
  rateLimit: {
    action: "rate_limit",
    aggregateBy: ["ip"],
    windowSize: 60,
    // Shared school IPs also send quiz reads, saves and activity events.
    // Authentication is separately budgeted per address and card in Postgres.
    windowLimit: 12000,
  },
};
