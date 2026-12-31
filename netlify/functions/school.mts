import { getDatabase } from "@netlify/database";
import { handle } from "../../hosted/api.mjs";

let database: ReturnType<typeof getDatabase>;
export default async (request: Request) => {
  database ??= getDatabase();
  return handle(request, database.pool);
};

export const config = {
  path: "/api/v1/*",
  rateLimit: { action: "rate_limit", aggregateBy: ["ip"], windowSize: 60, windowLimit: 240 },
};
