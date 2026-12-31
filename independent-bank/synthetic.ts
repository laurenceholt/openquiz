// Invented unit-test fixtures only. No licensed content in this package.
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";

export function synthetic() {
  const frameworkId = randomUUID(),
    standardId = randomUUID();
  const release = "fixture-v1";
  const items = ["CA", "CA", "NY", "TX"].map((state, i) => {
    const stem = "What is " + (i + 1) + " plus 1?";
    return {
      id: randomUUID(),
      family_id: randomUUID(),
      variant_id: "fixture-" + i,
      variant: 1,
      state,
      grade: "6",
      item_type: "MultipleChoice",
      stem,
      config: {
        min: 1,
        max: 1,
        order: ["a", "b"],
        options: { a: String(i + 2), b: String(i + 3) },
      },
      rubric: ["a"],
      presentation: gzipSync(
        JSON.stringify({ body: [["p", {}, stem]] }),
      ).toString("base64"),
      review_status: "human_review_pending",
    };
  });
  return {
    competency_framework: [
      {
        id: frameworkId,
        release,
        subject: "Mathematics",
        jurisdiction: "Fixture",
        title: "Fixture math",
      },
    ],
    competency_definition: [
      {
        id: standardId,
        framework_id: frameworkId,
        release,
        code: "ADD",
        statement: "Add one",
        license: "0BSD",
        attribution: "Open Quiz",
      },
    ],
    catalog_item: items,
    catalog_alignment: items.map((item) => ({
      catalog_id: item.id,
      release,
      standard_id: standardId,
      source_label: "LABEL",
      kind: "standard",
      primary_alignment: true,
    })),
  };
}
