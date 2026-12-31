import { test } from "node:test";
import assert from "node:assert/strict";
import { cardLink, destination, studentShortcut } from "../examples/tour/school.js";

const origin = "https://school.invalid",
  id = "2503bb11-dc9c-4419-8589-4a175fa72941";
const card = { joinCode: "B2C3D4E5", pin: "912345", icons: null };
const session = { role: "student", personId: "person", classId: "class" };
test("student shortcut contains no card secret and accepts only an assignment UUID", () => {
  const url = cardLink(origin, card);
  assert.equal(url, origin + "/#join=B2C3D4E5");
  const hash = new URL(url).hash;
  assert.equal(studentShortcut(hash).assignment, null);
  assert.equal(studentShortcut(hash + "&assignment=https://elsewhere.invalid").assignment, null);
  assert.equal(studentShortcut("#join=bad"), null);
  const shortcut = studentShortcut(hash + "&assignment=" + id + "&pin=999999");
  assert.deepEqual(shortcut, { joinCode: card.joinCode, mode: "join", assignment: id });
  assert.equal(destination(shortcut, card, session), "#student/person/class/practice/" + id);
  assert.equal(destination(shortcut, { joinCode: "ABCDEFGH" }, session), null);
  assert.equal(destination(shortcut, card, { ...session, role: "teacher" }), null);
});
test("picture card links open picture mode without embedding the sequence", () => {
  const url = cardLink(origin, { ...card, pin: null, icons: ["star", "cat", "star", "fish"] });
  assert.equal(url, origin + "/#join=B2C3D4E5&mode=icons");
  assert.equal(studentShortcut(new URL(url).hash).mode, "icons");
});
