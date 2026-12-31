import { h, many, button, link, guarded, pill, questionBody, solutionView, answerReview, showDialog } from "./ui.js";
import { messages } from "./player.js";

export function deliverySettings() {
  const mode = h("select", {}, new Option("Practice", "practice"), new Option("Assessment", "assessment"));
  const release = h("select");
  const answers = h("select");
  const attempts = h("input", { type: "number", min: 1, max: 100, value: 2 });
  mode.onchange = () => {
    const test = mode.value === "assessment";
    attempts.value = test ? "1" : "2";
    attempts.disabled = test;
    answers.replaceChildren(
      new Option(test ? "After everyone closes or I release scores" : "When correct or out of tries", test ? "closed" : "question"),
      new Option("When the student finishes", "complete"),
      ...(!test ? [new Option("After everyone closes", "closed")] : []),
      new Option("Never", "never"),
    );
    release.replaceChildren(
      ...(test ? [] : [new Option("After each answer", "immediate")]),
      new Option("After completion", "complete"),
      new Option("When I release scores", "manual"),
    );
  };
  mode.onchange();
  const minutes = h("input", { type: "number", min: 1, max: 1440, placeholder: "Untimed" });
  const opens = h("input", { type: "datetime-local" }),
    closes = h("input", { type: "datetime-local" });
  const readAloud = h("input", { type: "checkbox", checked: true });
  const shuffle = h("input", { type: "checkbox" }),
    block = h("input", { type: "checkbox", checked: true });
  const field = (text, input) => h("label", "field", text, input);
  return {
    view: [
      field("Mode", mode),
      field("Show results", release),
      h("label", "who", readAloud, "Allow read-aloud for questions and choices"),
      h(
        "details",
        "selectedItems",
        h("summary", "", "Timing and answer settings"),
        h(
          "div",
          "stack delivery",
          field("Show correct answers", answers),
          field("Attempts per question", attempts),
          field("Time limit in minutes", minutes),
          field("Opens (local time)", opens),
          field("Closes (local time)", closes),
          h("label", "who", shuffle, "Shuffle question order"),
          h("label", "who", block, "Block pasting"),
        ),
      ),
    ],
    options: () => ({
      mode: mode.value,
      scoreRelease: release.value,
      answerRelease: answers.value,
      maxAttempts: Number(attempts.value) || null,
      timeLimitMinutes: Number(minutes.value) || null,
      opensAt: opens.value ? new Date(opens.value).toISOString() : null,
      closesAt: closes.value ? new Date(closes.value).toISOString() : null,
      shuffleItems: shuffle.checked,
      readAloud: readAloud.checked,
      blockPaste: block.checked,
    }),
  };
}
async function watch(ctx, path, refresh, label) {
  // Event-driven on the school server only. The hosted demo is manual.
  try {
    const r = await fetch("/api/v1" + path + "/events", {
      headers: ctx.personal
        ? { "X-Open-Quiz-Browser": ctx.account.credentialId, "X-Open-Quiz-Role": "teacher" }
        : { Authorization: "Bearer " + ctx.account.token },
      signal: ctx.signal,
      redirect: "error",
    });
    if (!r.ok) throw Error();
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    while (!ctx.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n\n");
      rest = lines.pop();
      if (lines.some((line) => line.startsWith("event:"))) {
        await refresh();
        label.textContent = "Live";
      }
    }
  } catch {
    /* Manual refresh is always available. */
  }
  if (!ctx.signal.aborted) label.textContent = "Live updates stopped · Refresh to reconnect";
}

export async function classGrid(ctx, task, questions) {
  const path = ctx.root + "/assignments/" + task.id,
    table = h("div", "figureScroll"),
    label = pill("Snapshot");
  const release = button(
    "Release scores",
    () =>
      showDialog(
        "Release scores?",
        h("p", "", "Students can see their submitted results immediately. This also releases assessment keys set to wait for closure or release. This cannot be undone."),
        "Release",
        async () => {
          await ctx.call(path + "/release-scores", "POST", {});
          await ctx.refresh();
        },
      ),
    "btn",
  );
  const commentBox = (row, target) => h("textarea", {
    rows: 3, maxLength: 500, value: row.comments?.[target] || "",
  });
  async function sendComment(row, itemId, box) {
    if (box.value.trim() === (row.comments?.[itemId || "quiz"] || "")) return;
    await ctx.call(path + "/learners/" + row.learnerId + "/comment", "PUT",
      { itemId, text: box.value, runNumber: row.runNumber });
  }
  function quizComment(row) {
    const box = commentBox(row, "quiz");
    showDialog(row.name, h("label", "field", "Quiz comment shown with results", box),
      "Save comment", async () => {
        await sendComment(row, null, box);
        await refresh();
      });
  }
  let solutions = {};
  function inspect(row, i, answer) {
    const q = questions[i];
    const note = commentBox(row, q.id);
    const feedback = h(
      "select",
      {},
      new Option("No message", ""),
      Object.entries(messages).map(([key, text]) => new Option(text, key)),
    );
    feedback.value = answer.feedback || "";
    const writing = q.itemType === "WrittenResponse";
    const points = h("input", { type: "number", min: 0, max: answer.maxPoints,
      step: "any", required: true, value: answer.points ?? "" });
    const mark = h(
      "select",
      {},
      new Option("Use automatic score", ""),
      new Option("Correct", "1"),
      new Option("Incorrect", "0"),
    );
    mark.value = answer.override == null ? "" : String(answer.override);
    showDialog(
      row.name,
      h(
        "div",
        "stack",
        answerReview(q, answer, i + 1, solutions[q.id]),
        writing ? [h("div", "", h("strong", "", "Rubric"),
          h("p", "rubricText", q.rubric)),
          h("label", "field", "Points out of " + answer.maxPoints, points),
          h("p", "small muted", "Save your mark, then release scores when ready.")]
          : h("p", "small muted", "Original mark · " + (answer.originalCorrect ? "Correct" : "Incorrect")),
        ctx.personal && h("label", "field", "Answer comment shown with results", note),
        !ctx.hosted && [h("label", "field", "Feedback", feedback), !writing && h("label", "field", "Mark", mark)],
      ),
      ctx.hosted ? "Done" : "Save review",
      async () => {
        if (!ctx.hosted) {
          if (writing && !points.reportValidity()) throw Error("Enter points within the rubric range.");
          await ctx.call(path + "/reviews/" + answer.responseId, "PUT", {
            feedback: feedback.value || null,
            ...(writing ? { points: points.valueAsNumber } : { override: mark.value === "" ? null : Number(mark.value) }),
          });
          if (ctx.personal) await sendComment(row, q.id, note);
          await ctx.refresh();
        }
      },
    );
  }
  let request = 0;
  async function refresh() {
    const key = ++request;
    const data = await ctx.call(path + "/grid");
    if (key !== request || ctx.signal.aborted) return;
    solutions = data.solutions || {};
    release.hidden = data.scoresReleased || (task.scoreRelease !== "manual" &&
      !(task.mode === "assessment" && task.answerRelease === "closed"));
    const ids = data.itemIds;
    if (ids.join() !== task.itemIds.join() ||
        (ctx.personal && data.rows.filter(r => !r.withdrawn).map(r => r.learnerId).sort().join() !== [...task.learnerIds].sort().join())) {
      await ctx.refresh();
      return;
    }
    const cell = (row, id, i) => {
      const a = row.answers[id];
      const writing = questions[i].itemType === "WrittenResponse";
      const text = a && writing ? a.points == null ? "Needs marking" : a.points + " of " + a.maxPoints + " points" : a ? (a.correct ? "Correct" : "Incorrect") : "No answer";
      return h(
        "td",
        "",
        a && !a.responseId ? h("span", "", "Credit") : a
          ? h(
              "button",
              {
                className: writing ? "btn secondary" : "mark " + (a.correct ? "right" : "miss"),
                type: "button",
                "aria-label": row.name + ", question " + (i + 1) + ", " + text,
                onclick: () => inspect(row, i, a),
              },
              writing ? a.points == null ? "Mark" : a.points + "/" + a.maxPoints : a.correct ? "✓" : "×",
              a.feedback || row.comments?.[id] ? " ·" : "",
            )
          : h("span", { "aria-label": text }, "—"),
      );
    };
    table.replaceChildren(
      ...(data.unalignedAnswers ? [h("p", "padded", many(data.unalignedAnswers, "answer") +
        " without a verified standard. These count toward scores but are listed separately in progress reports.")] : []),
      ...(data.solutions ? [h("details", "padded",
        h("summary", "", "Questions and answer key"),
        questions.map((q, i) => h("div", "reviewLine", h("b", "", "Question " + (i + 1)),
          questionBody(q), solutionView(q, solutions[q.id]),
          q.itemType === "WrittenResponse" && h("p", "rubricText", q.rubric))),
      )] : []),
      h(
        "table",
        "matrix",
        h(
          "thead",
          "",
          h(
            "tr",
            "",
            h("th", { scope: "col" }, "Student"),
            ids.map((_, i) => h("th", { scope: "col" }, "Q" + (i + 1))),
            h("th", "", "Score"),
            h("th", "", "Tab exits"),
            h("th", "", "Blocked pastes"),
          ),
        ),
        h(
          "tbody",
          "",
          data.rows.map((row) =>
            h(
              "tr",
              "",
              h(
                "th",
                { scope: "row" },
                row.withdrawn ? row.name + " · left class" :
                  link(ctx.path + "/assignment/" + task.id + "/" + row.learnerId, row.name),
                ctx.personal && h("div", "", button(
                  row.comments?.quiz ? "Edit quiz comment" : "Quiz comment", () => quizComment(row), "plain",
                )),
                row.paused && " · paused",
                row.runNumber > 1 && " · attempt " + row.runNumber,
                row.dueAt && Date.parse(row.dueAt) !== Date.parse(task.dueAt) &&
                  h("div", "small muted", "Due " + new Date(row.dueAt).toLocaleString()),
              ),
              ids.map((key, i) => cell(row, key, i)),
              h("td", "", !ids.length ? "No score" : task.writingPoints
                ? row.pointsEarned != null ? row.pointsEarned + " / " + data.pointsPossible :
                  Object.values(row.answers).some(a => a.points == null) ? "Needs marking" : "—"
                : Object.values(row.answers).filter((a) => a.correct).length + " / " + ids.length),
              h("td", "", row.departures),
              h("td", "", row.blockedPastes),
            ),
          ),
        ),
        h(
          "tfoot",
          "",
          h(
            "tr",
            "",
            h("th", { scope: "row" }, "Correct / tried"),
            ids.map((key) => {
              const answers = data.rows.map((row) => row.answers[key]).filter((a) => a && a.correct != null);
              if (task.writingPoints?.[key]) return h("td", "", many(answers.length, "mark"));
              return h(
                "td",
                "",
                answers.length ? answers.filter((a) => a.correct).length + "/" + answers.length : "—",
              );
            }),
            h("td", { colSpan: 3 }, "averagePercent" in data &&
              (data.averagePercent == null ? "Class average pending" : "Class average " + Math.round(data.averagePercent) + "%")),
          ),
        ),
      ),
    );
  }
  await refresh();
  if (!ctx.hosted) void watch(ctx, path, refresh, label);
  return h(
    "section",
    "panel responseGrid",
    h(
      "div",
      "band",
      h("div", "who", h("h2", "", "Response grid"), label),
      h(
        "div",
        "who",
        release,
        button(
          "Refresh",
          guarded(() => ctx.refresh()),
          "btn secondary",
          "refresh",
        ),
      ),
    ),
    table,
    h(
      "p",
      "small muted",
      task.mode === "assessment" ? "Assessment" : "Practice",
      ctx.personal && " · Select a student’s name to adjust time or pasting for this quiz.",
      " · Select a mark to see the first answer. Tab exits and blocked pastes are context only and never affect scores.",
    ),
  );
}
