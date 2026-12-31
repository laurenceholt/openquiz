import {
  database,
  fail,
  missing,
  teaching,
  type Context,
  type Actor,
} from "./core.ts";
import {
  searchBank,
  previewBank,
  pinBank,
} from "../../independent-bank/adapter.ts";
import type { Pool } from "pg";
let library: Pool | undefined;
function bank() {
  if (!process.env.OQ_BANK_DATABASE_URL)
    fail(503, "No external question bank is configured");
  if (!library) library = database(process.env.OQ_BANK_DATABASE_URL);
  return library;
}
export async function external(c: Context) {
  await teaching(c.a);
  const q = Object.fromEntries(new URL(c.req.url).searchParams);
  return c.p.itemId
    ? ((await previewBank(bank(), c.p.itemId)) ?? missing())
    : searchBank(bank(), q);
}
// The browser filters a compact catalogue locally. Only the separate preview
// request downloads a presentation. Never serve retired school copies here.
export async function bankPicker(c: Context) {
  await teaching(c.a);
  const { itemId, state, grade, standard, itemType: type } = c.p;
  if (itemId) return (await previewBank(bank(), itemId)) ?? missing();
  return searchBank(bank(), { state, grade, standard, type }, true);
}
export async function pin(a: Actor, ids: string[]) {
  if (!process.env.OQ_BANK_DATABASE_URL) return ids;
  return pinBank(bank(), a.db.client, a.school, ids);
}
export const bankPaths = {
  "/api/v1/external-bank/items": {
    get: {
      operationId: "search_external_bank",
      summary: "Find external item IDs for a new quiz",
      description:
        "Pass the selected IDs to create_quiz alongside any local IDs. A school copy is pinned on creation.",
      security: [{ HTTPBearer: [] }],
      parameters: ["state", "grade", "type", "standard", "limit", "cursor"].map(
        (name) => ({
          name,
          in: "query",
          required: false,
          schema:
            name === "limit"
              ? { type: "integer", minimum: 1, maximum: 100 }
              : { type: "string", maxLength: 255 },
        }),
      ),
      responses: {
        200: {
          description:
            "Search results with review status, filters and pagination",
          content: { "application/json": { schema: { type: "object" } } },
        },
      },
    },
  },
  "/api/v1/external-bank/items/{itemId}": {
    get: {
      operationId: "preview_external_item",
      summary: "Inspect a library item before selecting it",
      security: [{ HTTPBearer: [] }],
      parameters: [
        {
          name: "itemId",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        200: {
          description: "Question with layout and provenance",
          content: { "application/json": { schema: { type: "object" } } },
        },
      },
    },
  },
};
