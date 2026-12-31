import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { validatePack } from "./import.ts";
import { searchBank, previewBank, pinBank } from "./adapter.ts";
import { synthetic } from "./synthetic.ts";

test("accept a well-formed variant pack", () => validatePack(synthetic()));
const cases: Record<string, (q: any) => void> = {
  "unresolved review flag": (q: any) => (q.review_status = "needs_correction"),
  "unexpected original": (q: any) => (q.original = {}),
  "invalid answer key": (q: any) => (q.rubric = ["missing"]),
  "scorer metadata in student controls": (q: any) => (q.config.rubric = ["a"]),
  "mismatched option labels": (q: any) => (q.config.order = ["a", "z"]),
  "malformed inline layout": (q: any) =>
    (q.presentation = gzipSync(
      JSON.stringify({ body: [["script", {}, "bad"]] }),
    ).toString("base64")),
  "external image": (q: any) =>
    (q.presentation = gzipSync(
      JSON.stringify({
        body: [
          [
            "img",
            { alt: "image", width: 56 },
            '<svg><image href="https://example.org/image.png"/></svg>',
          ],
        ],
      }),
    ).toString("base64")),
};
for (const [name, change] of Object.entries(cases)) {
  test("reject " + name, () => {
    const pack = synthetic();
    change(pack.catalog_item[0]);
    assert.throws(() => validatePack(pack));
  });
}
test("require a unique primary standard or an explicit unresolved marker", () => {
  const p = synthetic();
  p.catalog_alignment[0].primary_alignment = false;
  assert.throws(() => validatePack(p));
});
test("reject invalid input before issuing database queries", async () => {
  const db: any = {
    query() {
      throw Error("unexpected database call");
    },
  };
  const id = synthetic().catalog_item[0].id;
  for (const fn of [
    searchBank(db, { limit: 101 }),
    searchBank(db, { cursor: "x" }),
    previewBank(db, "x"),
    pinBank(db, db, id, [id, id]),
  ]) {
    await assert.rejects(fn, { status: 422 });
  }
});

test("allow an exact linear expression only in the declared variable", () => {
  const pack = synthetic();
  const i: any = pack.catalog_item[0];
  i.item_type = "ShortAnswer";
  i.config = { input: "algebra", variables: ["x"], mode: "expression" };
  i.rubric = "15 + 8x";
  validatePack(pack);
  for (const key of ["x = 5", "y + 2", "1 2x", "3x/0", "x^2", "x < 3"]) {
    i.rubric = key;
    assert.throws(() => validatePack(pack));
  }
});
