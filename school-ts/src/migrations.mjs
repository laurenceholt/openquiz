import { readdir } from "node:fs/promises";

// Only this diagnostic is safe for the setup command to print.
export class DuplicateMigrationError extends Error {}

// Check the names before opening any files. Cloud sync can create a second
// copy whose contents have not even been downloaded to this computer.
export async function migrationFiles(folder) {
  const names = (await readdir(folder))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const seen = new Map();
  for (const name of names) {
    const digits = name.match(/^\d+/)?.[0];
    if (!digits) continue;
    const number = Number(digits);
    if (seen.has(number)) {
      throw new DuplicateMigrationError(
        "Duplicate migration number " +
          number +
          ": " +
          seen.get(number) +
          " and " +
          name +
          ". Resolve the duplicate before continuing.",
      );
    }
    seen.set(number, name);
  }
  return names;
}
