import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import test from "node:test";
import { score } from "../demo/room.mjs";
import { unpack } from "./catalog.mjs";

const path = "private-bank/variants.json.gz";
test(
  "all packaged questions have usable layouts, complete keys and distinct wrong answers",
  { skip: !existsSync(path) },
  () => {
    const pack = JSON.parse(gunzipSync(readFileSync(path)));
    for (const row of pack.catalog_item) {
      const q = unpack(row);
      q.itemType = q.item_type;
      const { rubric, config, layout } = q;
      assert.ok(layout.body.length);
      assert.equal(score(q, rubric), true, row.id);
      let other;
      if (q.itemType === "ShortAnswer") {
        other = { decimal: "0.0", fraction: "0/1", mixed: "1 1/2", integer: "0" }[config.forms[0]];
        if (score(q, other))
          other = { decimal: "1.0", fraction: "1/1", mixed: "2 1/2", integer: "1" }[config.forms[0]];
      } else {
        assert.deepEqual([...config.order].sort(), Object.keys(config.options).sort());
        if (q.itemType === "Matching") {
          assert.deepEqual([...config.targetOrder].sort(), Object.keys(rubric).sort());
          const key = config.targetOrder[0];
          other = { ...rubric, [key]: config.order.find((id) => id !== rubric[key]) };
        } else {
          for (const key of config.order) assert.ok(layout.options[key].length, row.id);
          other = rubric.length > 1 ? [rubric[0]] : [config.order.find((id) => id !== rubric[0])];
        }
      }
      assert.equal(score(q, other), false, row.id);
    }
  },
);
