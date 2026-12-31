// A fixed-rule client using only the teacher-approved connection.
export async function runCoach(call, { classId, learnerId }) {
  const read = async (path, filters = {}) => (await call(path + "?" + new URLSearchParams(filters))).data;
  const root = "/classes/" + classId;
  const [ny] = await read("/standards", { code: "NY-6.RP.2" });
  if (!ny) return { message: "The unit-rate standard is unavailable." };
  const params = { learnerId, standardId: ny.id };
  const [progress] = await read(root + "/learners/progress", params);
  if (!progress) return { message: "No unit-rate answers yet. Assign some unit-rate questions first." };
  if (progress.firstAttempts === progress.firstCorrect)
    return { message: "All first answers on unit rates were correct. No practice added." };
  const miss = (await read(root + "/attempts", params)).find((a) => !a.correct && a.attemptNumber === 1);
  if (!miss) return { message: "Review the submitted work before assigning more practice." };
  const original = await call("/items/" + miss.itemId);
  const flipped =
    (original.familyId || original.id) === "2cdf4610-a64e-5716-b36a-fdee25f1cab9" && miss.answer[0] === "b";
  const links = async (id) => (await call("/standards/" + id + "?release=" + ny.release)).links;
  const target = (await links(ny.id)).find(
    (l) => l.relation === "hasStandardAlignment" && l.code === "6.RP.A.2",
  );
  const prior =
    target &&
    (await links(target.targetId)).find((l) => l.relation === "hasPrerequisite" && l.code === "6.RP.A.1");
  if (!prior) return { message: "No confirmed ratio prerequisite is available." };
  const items = await read("/items", {
    standardId: prior.targetId,
    release: ny.release,
    grade: "6",
    source: "school",
  });
  if (items.length < 2) return { message: "Two ratio questions are needed. No work assigned." };
  const itemIds = items.slice(0, 2).map((i) => i.id);
  const existing = (await read(root + "/assignments", { learnerId, limit: 200 })).find(
    (t) => t.status === "active" && itemIds.every((id) => t.itemIds.includes(id)),
  );
  if (existing)
    return {
      task: existing.id,
      message: "These ratio questions are already assigned in “" + existing.title + "”.",
    };
  const task = await call(
    root + "/assignments",
    "POST",
    { title: "Ratio check", learnerIds: [learnerId], itemIds },
    "ratio-" + learnerId + "-" + miss.assignmentId,
  );
  if (task.status === "cancelled")
    return { message: "The previous ratio check was cancelled. You can reopen it from the class." };
  const reason = flipped
    ? "The first answer reversed cards and minutes."
    : "A unit-rate question was missed on the first try.";
  return { task: task.id, message: reason + " The coach assigned two questions to check ratio order." };
}
