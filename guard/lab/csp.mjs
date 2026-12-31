// Print the hashes for a standalone host with a restrictive Content Security Policy.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
for (const name of ["script", "style"]) {
  const source = html.split("<" + name + ">")[1].split("</" + name + ">")[0];
  console.log(
    name +
      "-src 'sha256-" +
      createHash("sha256").update(source).digest("base64") +
      "'",
  );
}
