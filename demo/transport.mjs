import { createRoom } from "./room.mjs";
import { bank, graph, school } from "./sample.js";

const key = "openquizme.school.v2";
function read() {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
function save(state) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* Storage may be unavailable. */
  }
}
const room = createRoom(bank, graph, school, read(), save);
export const api = room.client;
export async function session() {
  return {
    school: school.name,
    accounts: room.accounts.map((p) => ({ ...p, connection: room.connection(p.id) })),
  };
}
export function reset() {
  try {
    localStorage.removeItem(key);
  } catch {
    /* In-memory demo. */
  }
  location.hash = "teacher";
  location.reload();
}
// Keep two open copies of the fictional school from overwriting each other's work.
window.addEventListener("storage", (e) => {
  if (e.key === key) location.reload();
});
