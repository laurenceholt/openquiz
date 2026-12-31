import { isMathSubject } from "./math/latex.ts";
import { renderWidget } from "./math/widgets.ts";
import { gunzipSync } from "node:zlib";

export function unpack(row: any) {
  const { presentation, source_tables, ...result } = row;
  // Standalone items keep their original wire shape, including bank previews.
  if (result.passageId == null) delete result.passageId;
  if (presentation)
    result.layout = JSON.parse(
      gunzipSync(Buffer.from(presentation, "base64"), {
        maxOutputLength: 8 * 1024 * 1024,
      }).toString(),
    );
  // Older MathML loses the distinction between dates and fractions,
  // or between coordinate commas and thousands. Recover the authored text.
  // Never send the authoring record or any private key to the player.
  if (source_tables?.length && result.layout) {
    const stack = isMathSubject(result.subject);
    let n = 0;
    for (const [i, node] of result.layout.body.entries()) {
      if (node[0] === "div" && node[2]?.[0] === "table" && source_tables[n])
        result.layout.body[i] = renderWidget(source_tables[n++], stack);
    }
  }
  return result;
}
