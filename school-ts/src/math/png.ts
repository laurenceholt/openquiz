import { crc32, inflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { checkInput as valid } from "./exact.ts";

const sizeLimit = 65536;
const signature = Buffer.from("89504e470d0a1a0a", "hex");
const invalid =
  "Use a complete, static PNG of at most 64 KiB, 1600 pixels per side and 1 megapixel.";

// Remove ancillary data before decoding. Never decompress text, ICC or animation chunks.
function strip(encoded: string) {
  valid(
    typeof encoded === "string" &&
      encoded.length <= 87384 &&
      encoded.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(encoded),
    invalid,
  );
  const bytes = Buffer.from(encoded, "base64");
  valid(
    bytes.length <= sizeLimit && bytes.subarray(0, 8).equals(signature),
    invalid,
  );
  const keep: Buffer[] = [signature],
    compressed: Buffer[] = [];
  let start = 8;
  for (let i = 0; i < 256; i++) {
    valid(start + 12 <= bytes.length, invalid);
    const size = bytes.readUInt32BE(start),
      tag = bytes.toString("latin1", start + 4, start + 8),
      end = start + 12 + size;
    valid(
      end <= bytes.length &&
        /^[A-Za-z]{4}$/.test(tag) &&
        crc32(bytes.subarray(start + 4, end - 4)) ===
          bytes.readUInt32BE(end - 4),
      invalid,
    );
    if (!i) {
      valid(tag === "IHDR" && size === 13, invalid);
      const w = bytes.readUInt32BE(start + 8),
        h = bytes.readUInt32BE(start + 12);
      valid(
        w &&
          h &&
          w <= 1600 &&
          h <= 1600 &&
          w * h <= 1048576 &&
          bytes[start + 16] <= 8,
        invalid,
      );
    } else valid(!["IHDR", "acTL", "fcTL", "fdAT"].includes(tag), invalid);
    if (["IHDR", "IDAT", "PLTE", "tRNS", "IEND"].includes(tag))
      keep.push(bytes.subarray(start, end));
    else valid(/^[a-z]/.test(tag), invalid);
    if (tag === "IDAT") compressed.push(bytes.subarray(start + 8, end - 4));
    if (tag === "IEND") {
      valid(
        size === 0 && end === bytes.length && compressed.length > 0,
        invalid,
      );
      // pngjs bounds non-interlaced expansion. Bound interlaced data explicitly too.
      if (bytes[28] !== 0)
        inflateSync(Buffer.concat(compressed), {
          maxOutputLength: 4 * 1048576 + 7 * 1600,
        });
      return Buffer.concat(keep);
    }
    start = end;
  }
  valid(false, invalid);
}
export function pngNode(base64: string, alt: string, width: number): any[] {
  let canonical: Buffer, naturalWidth: number;
  try {
    const image = PNG.sync.read(strip(base64), { checkCRC: true });
    naturalWidth = image.width;
    canonical = PNG.sync.write(image, {
      colorType: 6,
      bitDepth: 8,
      deflateLevel: 6,
      deflateStrategy: 1,
    });
  } catch {
    valid(false, invalid);
  }
  valid(
    canonical.length <= sizeLimit,
    "Re-encoded PNG exceeds 64 KiB. Reduce the dimensions or detail.",
  );
  return [
    "png",
    { alt, width: Math.min(naturalWidth, width) },
    canonical.toString("base64"),
  ];
}
