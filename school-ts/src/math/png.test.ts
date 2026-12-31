// Native PNG tests use deterministic synthetic pixel data. Compression bytes may
// differ from a different encoder. Pixel identity and metadata removal are stable.
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { renderWidget, prepare } from "./index.ts";
function chunk(tag: string, data: Buffer) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(tag, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, out.length - 4)), out.length - 4);
  return out;
}
function sample(width = 48, height = 32, animated = false, gray = false) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = gray ? 0 : 6;
  const row = width * (gray ? 1 : 4) + 1,
    raw = Buffer.alloc(row * height);
  let value = 1;
  for (let i = 0; i < height; i++) {
    const start = i * row + 1;
    if (gray) {
      for (let j = 0; j < width; j++) {
        value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
        raw[start + j] = value >>> 24;
      }
    } else raw.fill(Buffer.from([16, 32, 48, 128]), start, (i + 1) * row);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from("Author\0Private Author")),
    chunk(
      "zTXt",
      Buffer.concat([
        Buffer.from("Source\0\0"),
        deflateSync("https://example.invalid/private"),
      ]),
    ),
    ...(animated ? [chunk("acTL", Buffer.alloc(8))] : []),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const png = sample();
const widget = {
  kind: "image",
  alt: "A blue rectangle.",
  width: 36,
  pngBase64: png.toString("base64"),
};
test("canonical PNG keeps only pixels, transparency and the requested width", () => {
  const [name, attrs, content] = renderWidget(widget);
  assert.equal(name, "png");
  assert.deepEqual(attrs, { alt: widget.alt, width: 36 });
  const clean = Buffer.from(content, "base64");
  for (const marker of ["Private Author", "tEXt", "zTXt"])
    assert.ok(!clean.includes(marker));
  const image = PNG.sync.read(clean);
  assert.equal(image.width, 48);
  assert.equal(image.height, 32);
  assert.deepEqual(image.data, PNG.sync.read(png).data);
  assert.equal(renderWidget({ ...widget, width: 640 })[1].width, 48);
  assert.equal(renderWidget({ ...widget, pngBase64: content })[2], content);
  const item = { stem: "A picture", config: {}, widgets: [{ ...widget }] };
  const layout = prepare(item);
  assert.equal(item.widgets[0].pngBase64, content);
  assert.equal(layout.body[1][2], content);
});
test("enforce size again after conversion to RGBA", () => {
  const pixels = sample(250, 250, false, true);
  assert.ok(pixels.length <= 65536);
  assert.throws(
    () => renderWidget({ ...widget, pngBase64: pixels.toString("base64") }),
    /Re-encoded/,
  );
});
const bad = [
  { pngBase64: "https://example.invalid/test.png" },
  { pngBase64: "data:image/png;base64," + widget.pngBase64 },
  ...[
    Buffer.from("<svg/>"),
    png.subarray(0, -4),
    Buffer.concat([png, Buffer.from("extra")]),
    Buffer.concat([png.subarray(0, -1), Buffer.from([0])]),
    sample(1601, 1),
    sample(1200, 900),
    sample(48, 32, true),
  ].map((b) => ({ pngBase64: b.toString("base64") })),
  { pngBase64: "a".repeat(90000) },
  { alt: null },
  { alt: " \t" },
  { alt: "   " },
  { width: 821 },
  { src: "https://example.invalid/pixel" },
];
bad.forEach((change, i) =>
  test("invalid PNG input " + i, () =>
    assert.throws(() => renderWidget({ ...widget, ...change }), {
      status: 422,
    }),
  ),
);
