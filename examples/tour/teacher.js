import { answerFrom } from "./player.js";
import { classGrid } from "./grid.js";
import { questionView } from "./student.js";
import { phoneButton } from "./phone.js";
import { api } from "./transport.js";
import { runCoach } from "./coach.js";
import { composePage } from "./compose.js";
import {
  all,
  answerReview,
  workReview,
  answerText,
  avatar,
  byId,
  back,
  button,
  byRecent,
  due,
  empty,
  guarded,
  h,
  heading,
  icon,
  link,
  many,
  stemText,
  nameSort,
  pill,
  showDialog,
  statusBadge,
  studentStatus,
} from "./ui.js";

const connected = new Map();
const assignmentTabs = new Set();
const plus = (href, caption = "New assignment") => link(href, [icon("plus", 20), caption], "btn");
const average = (statuses) => {
  const finished = statuses.filter((s) => s.done && !s.pending);
  const total = finished.reduce((n, s) => n + s.total, 0);
  return total ? Math.round((100 * finished.reduce((n, s) => n + s.score, 0)) / total) + "%" : "—";
};
function progress(value, total) {
  return h(
    "div",
    "progressline",
    h("progress", { value, max: total || 1, "aria-label": "Completed" }),
    value + " / " + total,
  );
}
function taskLink(ctx, task) {
  const done = task.learnerIds.filter((id) => ctx.status(task, id).done).length;
  return link(
    ctx.path + "/assignment/" + task.id,
    [
      h("div", "between", h("strong", "", task.title), icon("next", 16)),
      h("p", "small muted", many(task.itemIds.length, "question"), " · ", due(task.dueAt)),
      task.status === "cancelled" ? pill("Cancelled") : progress(done, task.learnerIds.length),
    ],
    "tasklink",
  );
}
function classHome(ctx) {
  const { base, path, classes, section, roster, tasks, status } = ctx;
  const active = tasks.filter((t) => t.status === "active");
  const archived = tasks.filter((t) => t.status === "cancelled");
  const rosterRows = roster.map((p) => {
    const work = active.filter((t) => t.learnerIds.includes(p.id)).map((t) => status(t, p.id));
    return link(
      path + "/learner/" + p.id,
      [
        h("div", "who", avatar(p.displayName), p.displayName),
        h("span", "completed", work.length ? work.filter((s) => s.done).length + " / " + work.length : "—"),
        h("span", "grade", average(work)),
        icon("next", 16),
      ],
      "rosterRow",
    );
  });
  const list = h(
    "section",
    { className: "panel roster", "aria-label": section.title + " students" },
    h("div", "band", icon("people", 20), h("h2", "", "Students"), pill(roster.length)),
    h("div", "rosterRow labels", h("span", "", "Name"), h("span", "", "Finished"), h("span", "", "Score")),
    rosterRows.length ? rosterRows : empty("No students enrolled"),
    rosterRows.length > 0 && h("p", "footnote", "Scores use first answers on completed assignments."),
  );
  const work = h(
    "section",
    { className: "panel assignments", "aria-label": section.title + " assignments" },
    h("div", "band", icon("paper", 20), h("h2", "", "Assignments"), pill(active.length)),
    active.map((t) => taskLink(ctx, t)),
    !active.length &&
      empty("No assignments yet", "Choose questions for " + section.title + " to get started."),
    link(path + "/new", [icon("plus", 18), "New assignment"], "addlink"),
    archived.length > 0 &&
      h(
        "details",
        "archive",
        h("summary", "", "Cancelled (" + archived.length + ")"),
        archived.map((t) => taskLink(ctx, t)),
      ),
  );
  const panel = h("div", "split", list, work);
  const students = button("Students (" + roster.length + ")", () => swap(false), "");
  const assignments = button("Assignments (" + active.length + ")", () => swap(true), "");
  function swap(showWork) {
    if (showWork) assignmentTabs.add(path);
    else assignmentTabs.delete(path);
    panel.classList.toggle("showWork", showWork);
    students.setAttribute("aria-pressed", String(!showWork));
    assignments.setAttribute("aria-pressed", String(showWork));
  }
  swap(assignmentTabs.has(path));
  return h(
    "div",
    "",
    heading("My classes", null, h("div","assignmentActions", ctx.journal && roster.length>0 && agentButton(ctx), plus(path + "/new"))),
    h(
      "nav",
      { "aria-label": "Your classes", className: "courses" },
      classes.map((c) =>
        h(
          "a",
          {
            className: "course",
            href: base + "/" + c.id,
            "aria-current": c.id === section.id ? "page" : "false",
          },
          h("div", "", h("strong", "", c.title), h("span", "", many(c.learnerCount, "student"))),
          h("span", "geometry", h("i", ""), h("i", ""), h("i", "")),
        ),
      ),
    ),
    ctx.printPanel, h("div", "sectionTabs", students, assignments),
    panel,
  );
}

function needsPractice(ctx, task, learner) {
  if (!ctx.followUp || task.status !== "active" || !task.learnerIds.includes(learner.id)) return false;
  const s = ctx.status(task, learner.id);
  return s.done && !s.pending && s.score < s.total;
}

function practiceAction(ctx, task, learner, credential) {
  const existing = ctx.tasks.find((t) => t.followUpFor === task.id && t.learnerIds.includes(learner.id));
  const target = (id) => ctx.path + "/assignment/" + id;
  if (existing)
    return link(
      target(existing.id),
      existing.status === "cancelled" ? "View cancelled follow-up" : "View follow-up",
      "btn secondary",
    );
  const call = credential ? api(credential.token) : ctx.call;
  const root = ctx.root + "/assignments";
  const first = learner.displayName.split(" ")[0];
  return button(
    "Review follow-up",
    guarded(async (event) => {
      const trigger = event.currentTarget;
      const preview = await call(root + "/" + task.id + "/follow-up?learnerId=" + learner.id);
      if (!trigger.isConnected) return;
      if (preview.existingAssignmentId) {
        ctx.go(target(preview.existingAssignmentId), "A follow-up already exists for this student.");
        return;
      }
      if (preview.status !== "ready") {
        const explanation = {
          incomplete: "Finish the assignment before planning more practice.",
          all_correct: "All first answers were correct.",
          no_match:
            "No unused questions match the grade and exact standard of a missed question. Choose questions from the bank instead.",
        };
        trigger.replaceWith(
          h(
            "div",
            "",
            h("p", "small muted", explanation[preview.status]),
            link(ctx.path + "/new/" + learner.id, "Choose questions", "addlink"),
          ),
        );
        return;
      }

      const choices = preview.items.map((q) => ({
        q,
        box: h("input", { type: "checkbox", checked: true }),
      }));
      const selected = () => choices.filter((c) => c.box.checked).map((c) => c.q.id);
      const title = h("input", {
        type: "text",
        required: true,
        maxLength: 180,
        value: ("Follow-up · " + task.title).slice(0, 180),
      });
      const count = h("span", "small muted");
      const content = h(
        "div",
        "practicePlan",
        h(
          "p",
          "muted",
          learner.displayName +
            " missed " +
            preview.missedCount +
            " of " +
            preview.itemCount +
            " questions on the first try. These suggestions match the same grade and standard.",
        ),
        h("label", "planTitle", "Assignment name", title),
        h("div", "between", h("strong", "", credential ? "Practice coach" : "Teacher selection"), count),
        choices.map(({ q, box }) =>
          h(
            "section",
            "planCard",
            h(
              "label",
              "planInclude",
              box,
              h(
                "span",
                "",
                q.standardCode + " · " + (q.reason === "new_family" ? "New question" : "Another version"),
                h(
                  "small",
                  "muted",
                  (q.sourceNumbers.length > 1 ? "Based on questions " : "Based on question ") +
                    q.sourceNumbers.join(", ") +
                    " · Grade " +
                    q.grade +
                    (q.state ? " · " + q.state : ""),
                ),
              ),
            ),
            questionView(q, true),
          ),
        ),
      );
      let previous, key;
      const send = showDialog(
        "Follow-up practice",
        content,
        credential ? "Assign as coach" : "Assign to " + first,
        async () => {
          const body = {
            title: title.value.trim(),
            learnerIds: [learner.id],
            itemIds: selected(),
            followUpFor: task.id,
          };
          if (!body.itemIds.length || !body.title)
            throw Error("Enter a title and choose at least one question.");
          const encoded = JSON.stringify(body);
          if (previous !== encoded) {
            key = crypto.randomUUID();
            previous = encoded;
          }
          const result = await call(root, "POST", body, key);
          ctx.chooseStudent(learner.id);
          ctx.go(
            target(result.id),
            "Follow-up assigned to " + learner.displayName + (credential ? " by Practice coach." : "."),
          );
        },
      );
      const sync = () => {
        const n = selected().length;
        count.textContent = n + " of " + choices.length + " selected";
        send.disabled = !n || !title.value.trim() || !!send.dataset.busy;
      };
      content.oninput = sync;
      sync();
    }),
    "btn secondary",
  );
}

function review(ctx, task, learner, expand, questions) {
  const s = ctx.status(task, learner.id);
  const lines = h("div", "answerItems");
  const details = h(
    "details",
    "studentAnswer",
    h(
      "summary",
      "",
      h("div", "who", avatar(learner.displayName), learner.displayName),
      h("div", "who", statusBadge(s), icon("down", 16)),
    ),
    lines,
  );
  details.ontoggle = async () => {
    if (!details.open || lines.childNodes.length) return;
    if (!s.answered) {
      lines.append(h("p", "muted padded", "No answers submitted."));
      return;
    }
    lines.textContent = "Loading answers…";
    try {
      const views = await Promise.all(
        task.itemIds.map(async (id, i) => {
          const response = s.rows.find((r) => r.itemId === id);
          if (response) return answerReview(questions[i], response, i + 1);
          return h("p", "reviewLine muted", "Question " + (i + 1) + " · Unanswered");
        }),
      );
      lines.replaceChildren(...views);
      if (needsPractice(ctx, task, learner)) {
        lines.prepend(
          h("div", "planAction", h("strong", "", "Follow-up practice"), practiceAction(ctx, task, learner)),
        );
      }
    } catch (error) {
      lines.textContent = error.message;
    }
  };
  if (expand) details.open = true;
  return details;
}

function correctButton(ctx, task, q) {
  return button("Correct this question", () => {
    const path = ctx.root + "/assignments/" + task.id + "/items/" + q.id + "/corrections";
    const action = h("select", {},
      q.itemType !== "WrittenResponse" && new Option("Use the new key", "key"),
      new Option("Give everyone credit", "credit"),
      new Option("Leave the question out", "omit"),
    );
    const words = q.config.input === "text";
    const form = h("form", { onsubmit: (e) => e.preventDefault() }, words
      ? h("label", "field", "Accepted answers, one per line", h("textarea", { name: "accepted", rows: 4 }))
      : questionView(q, false, false));
    const result = h("p", { role: "status", className: "small" });
    const help = h("p", "small muted");
    let change, generation = 0;
    const preview = button("Preview changes", guarded(async () => {
      const current = ++generation;
      const body = { action: action.value, rubric: action.value !== "key" ? null : words
        ? form.elements.accepted.value.split(/\r?\n/).filter((line) => line.trim())
        : answerFrom(form, q) };
      const plan = await ctx.call(path + "/preview", "POST", body);
      if (current !== generation || !result.isConnected) return;
      change = { ...body, preview: plan.preview };
      result.textContent = many(plan.changedMarks, "mark") + " will change. " +
        many(plan.protectedMarks, "manual mark") + " kept in history.";
      apply.disabled = false;
    }), "btn secondary");
    const content = h("div", "stack", h("label", "field", "Correction", action), help, form, preview, result);
    const apply = showDialog("Correct this question", content, "Apply correction", async () => {
      if (!change) throw Error("Preview the correction first.");
      await ctx.call(path, "POST", change);
      await ctx.refresh("Question corrected for this assignment.");
    });
    function reset() {
      generation++;
      change = null;
      result.textContent = "";
      apply.disabled = true;
      form.hidden = action.value !== "key";
      help.textContent = {
        key: "Enter the correct answer below. It will apply to past and future answers on this assignment. Manual marks stay in place.",
        credit: "All assigned students get credit, even without an answer. Manual marks stay in place.",
        omit: "Remove this question from the assignment and its score. Answers and manual marks stay in history.",
      }[action.value];
    }
    content.oninput = content.onchange = reset;
    reset();
  }, "btn secondary");
}

// Manage one student's work without making a copy of the assignment.
function manageStudents(ctx, task, focus, questions) {
  const path = ctx.root + "/assignments/" + task.id;
  const when = (value) => value ? new Date(value).toLocaleString() : "None";
  function dateInput(value) {
    const field = h("input", { type: "datetime-local" });
    if (value) {
      const d = new Date(value);
      field.value = new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    return field;
  }
  function past(run) {
    function entry(row, draft) {
      const i = questions.findIndex(q => q.id === row.itemId);
      return h("div", "reviewLine",
        h("strong", "", i < 0 ? "Omitted question" : "Question " + (i + 1)),
        draft ? " · Draft" : " · Try " + row.attemptNumber + " · " +
          (row.points == null ? "Unmarked" : row.points + " / " + row.maxPoints + " points"),
        h("div", "answer", i < 0 ? JSON.stringify(row.answer) : answerText(questions[i], row.answer)),
        workReview(questions[i], row.working),
      );
    }
    return h("details", "selectedItems",
      h("summary", "", "Attempt " + run.runNumber),
      h("p", "small muted", "Restarted " + when(run.restartedAt)),
      run.responses.map(row => entry(row, false)),
      run.drafts.map(row => entry(row, true)),
      !run.responses.length && !run.drafts.length && h("p", "", "No saved answers."),
    );
  }
  return button("Manage students", () => {
    const students = h("select", {}, new Option("Choose a student", ""),
      ctx.roster.map(p => new Option(p.displayName + (task.learnerIds.includes(p.id) ? " · Assigned" : ""), p.id)));
    const controls = h("div", { className: "stack", "aria-live": "polite" });
    const auto = h("input", { type: "checkbox", checked: task.autoEnroll });
    const automatic = button("Save enrollment", guarded(async () => {
      await ctx.call(path, "PATCH", { version: task.version, autoEnroll: auto.checked });
      await ctx.refresh("Enrollment updated for future students.");
    }), "btn secondary");
    const content = h("div", "stack",
      task.wholeClass && [h("label", "who", auto, "Include students who join before this assignment closes"), automatic],
      h("label", "field", "Student on this assignment", students), controls,
    );
    function confirm(title, text, label, action) {
      byId("dialog").close();
      showDialog(title, h("p", "", text), label, action, true);
    }
    students.onchange = guarded(async () => {
      const person = ctx.roster.find(p => p.id === students.value);
      controls.replaceChildren();
      if (!person) return;
      const url = path + "/learners/" + person.id;
      const name = person.displayName;
      if (!task.learnerIds.includes(person.id)) {
        controls.append(button("Add to assignment", guarded(async () => {
          await ctx.call(url, "PUT");
          await ctx.refresh(name + " is assigned. Any earlier work has been restored.");
        })));
        return;
      }
      const [settings, history] = await Promise.all([ctx.call(url), ctx.call(url + "/restarts")]);
      if (ctx.signal.aborted || students.value !== person.id) return;
      const due = dateInput(settings.dueAt);
      const close = dateInput(settings.closesAt);
      const runNumber = (history.data[0]?.runNumber || 0) + 1;
      const warning = h("div", { className: "notice", role: "status" },
        h("p", "", "This quiz will close before the due date."),
        button("Keep open until due date", () => {
          close.value = due.value;
          checkDates();
        }, "btn secondary"),
      );
      function checkDates() {
        const end = close.value || task.closesAt;
        warning.hidden = !end || !due.value || Date.parse(end) >= Date.parse(due.value);
      }
      due.oninput = close.oninput = checkDates;
      checkDates();
      const save = button("Save dates", guarded(async () => {
        if (!due.reportValidity() || !close.reportValidity()) return;
        const iso = field => field.value ? new Date(field.value).toISOString() : null;
        await ctx.call(url, "PATCH", { dueAt: iso(due), closesAt: iso(close) });
        await ctx.refresh("Dates updated for " + name + ".");
      }));
      controls.append(
        h("p", "small muted", "Class due date · " + when(task.dueAt) + ". Class closing time · " + when(task.closesAt) + "."),
        h("label", "field", "Individual due date", due),
        h("label", "field", "Individual closing time", close),
        warning,
        h("p", "small muted", "Leave a field blank to use the class setting. Closing stops submissions. The quiz timer still applies."),
        save,
        h("div", "assignmentActions",
          button("Restart quiz", () => confirm("Restart for " + name + "?",
            "All questions will start over for this student. Only the new attempt will count. Earlier answers, drafts and marks stay in history. The closing time still applies.",
            "Confirm restart", async () => {
              await ctx.call(url + "/restarts", "POST", { runNumber });
              await ctx.refresh("Quiz restarted for " + name + ".");
            }), "btn secondary"),
          button("Remove from assignment", () => confirm("Remove " + name + "?",
            "The assignment and grade will be hidden. Adding this student again restores their work.",
            "Remove student", async () => {
              await ctx.call(url, "DELETE");
              await ctx.refresh(name + " removed from this assignment.");
            }), "btn secondary"),
        ),
      );
      if (history.data.length) controls.append(h("h3", "", "Earlier attempts"), ...history.data.map(past));
    });
    showDialog("Manage students", content, "Done", async () => {});
    if (focus) {
      students.value = focus.id;
      students.dispatchEvent(new Event("change"));
    }
  }, "btn secondary");
}

async function assignment(ctx, task) {
  const { path, root, call, roster, status, refresh } = ctx;
  const assigned = roster.filter((p) => task.learnerIds.includes(p.id));
  const focus = assigned.find((p) => p.id === ctx.learnerId);
  const people = focus ? [focus] : assigned;
  if (people.length === 1) ctx.chooseStudent(people[0].id);
  const work = people.map((p) => status(task, p.id));
  const cancelled = task.status === "cancelled";
  const verb = cancelled ? "Reopen" : "Cancel";
  const change = () =>
    showDialog(
      verb + " assignment?",
      h(
        "p",
        "muted",
        cancelled
          ? "This will appear again for the original students, with all saved answers."
          : "This will disappear from students’ lists. Saved answers and scores will be kept.",
      ),
      cancelled ? "Reopen" : "Yes, cancel",
      async () => {
        await call(root + "/assignments/" + task.id, "PATCH", {
          version: task.version,
          status: cancelled ? "active" : "cancelled",
        });
        await refresh(cancelled ? "Assignment reopened." : "Assignment cancelled.");
      },
      !cancelled,
    );
  const omitted = ctx.personal && !cancelled
    ? await Promise.all((task.omittedItemIds || []).map((id) => call("/items/" + id)))
    : [];
  const assignedItems = ctx.hosted ? (await call("/items?assignmentId=" + task.id)).data : null;
  const originals = assignedItems
    ? task.itemIds.map((id) => assignedItems.find((q) => q.id === id))
    : await Promise.all(task.itemIds.map((id) => call("/items/" + id)));
  const enabled = task.workingItemIds && new Set(task.workingItemIds);
  const questions = enabled
    ? originals.map((q) => ({ ...q, config: { ...q.config, allowWorking: enabled.has(q.id) } }))
    : originals;
  const readings = new Map();
  await Promise.all([...questions, ...omitted].map(async q => {
    if (!q.passageId) return;
    if (!readings.has(q.passageId)) readings.set(q.passageId, call("/passages/" + q.passageId));
    q.passage = await readings.get(q.passageId);
  }));
  return h(
    "div",
    "",
    focus ? back(path + "/learner/" + focus.id, focus.displayName) : back(path, ctx.section.title),
    heading(
      task.title,
      [
        focus ? focus.displayName : many(people.length, "student"),
        " · ",
        many(task.itemIds.length, "question"),
        " · ",
        due(task.dueAt),
        task.agentName && " · Assigned by " + task.agentName,
      ],
      h(
        "div",
        "assignmentActions",
        !cancelled && ctx.personal && manageStudents(ctx, task, focus, questions),
        !cancelled && ctx.personal && focus && accommodationsButton(ctx, focus, task),
        !cancelled && phoneButton(ctx, people, task.id),
        focus
          ? link(path + "/assignment/" + task.id, "All results", "btn secondary")
          : button(verb + " assignment", change, "btn secondary"),
      ),
    ),
    ctx.delivery && !focus && !cancelled && (await classGrid(ctx, task, questions)),
    task.followUpFor &&
      link(
        path + "/assignment/" + task.followUpFor + (people.length === 1 ? "/" + people[0].id : ""),
        "View original results",
        "back",
      ),
    cancelled && h("p", "notice", "This assignment is cancelled."),
    h(
      "div",
      "detailsGrid",
      h(
        "section",
        "panel",
        h(
          "div",
          "band",
          h("h2", "", "Student results"),
          pill(work.filter((s) => s.done).length + " / " + work.length + " finished"),
        ),
        people.map((p) => review(ctx, task, p, !!focus, questions)),
        !people.length && empty("No current students"),
      ),
      h(
        "section",
        "panel",
        h("div", "band", h("h2", "", "Questions"), pill(questions.length)),
        questions.map((q, i) =>
          h(
            "div",
            "outline",
            h("span", "index", i + 1),
            h(
              "div",
              "outlineBody",
              h("p", "", stemText(q)),
              h(
                "small",
                "muted",
                [
                  q.state,
                  q.standardCodes?.join(" · ") || q.standardCode,
                  q.variant && "Variant " + q.variant,
                  q.config?.allowWorking && "Optional work enabled",
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
              q.layout &&
                h("details", "assignedPreview", h("summary", "", "View question"), questionView(q, true)),
              ctx.personal && !cancelled && correctButton(ctx, task, q),
            ),
          ),
        ),
        omitted.map((q) => h("div", "padded stack", pill("Left out"), h("p", "", stemText(q)),
          correctButton(ctx, task, q))),
      ),
    ),
  );
}

async function practiceCoach(ctx, p) {
  const { call, account, section } = ctx;
  const key = account.id;
  const node = h("section", "panel padded coach");
  const grant = (await all(call, "/me/agents")).find((a) => a.agentName === "Practice coach");
  let issued = connected.get(key);
  // The browser-only example may restore its fictional credential on reload.
  if (!issued && account.connection?.id === grant?.id) issued = account.connection;
  const ready = grant && grant.id === issued?.id && grant.expiresAt;
  const text = h("div", { className: "coachResult", role: "status" });
  const control = button(
    grant ? "Revoke access" : "Approve coach",
    guarded(async () => {
      if (grant) {
        await call("/me/agents/" + grant.id, "DELETE");
        connected.delete(key);
        await ctx.refresh("Coach access revoked. Assigned practice stays in place.");
      } else {
        showDialog(
          "Approve practice coach?",
          h(
            "p",
            "muted",
            "For one hour this example coach can read student answers, view the question bank and assign practice in all your classes. You can revoke access at any time.",
          ),
          "Approve for 1 hour",
          async () => {
            const login = await call("/me/agents", "POST", { agentName: "Practice coach", validHours: 1 });
            connected.set(key, login);
            await ctx.refresh("Coach approved for one hour.");
          },
        );
      }
    }),
    grant ? "plain small" : "btn secondary",
  );
  const run = button(
    ctx.followUp ? "Run ratio check" : "Run coach",
    guarded(async () => {
      const result = await runCoach(api(issued.token), { classId: section.id, learnerId: p.id });
      if (result.task) {
        ctx.chooseStudent(p.id);
        await ctx.refresh(result.message);
      } else text.textContent = result.message;
    }),
  );
  const sources = ctx.tasks.filter((t) => needsPractice(ctx, t, p));
  node.append(h("div", "who", icon("spark", 22), h("h2", "", "Practice coach")));
  if (ctx.followUp) {
    node.append(
      h(
        "p",
        "muted",
        "Find up to three practice questions on the standards " +
          p.displayName.split(" ")[0] +
          " missed. Review them before the coach assigns them.",
      ),
      h("div", "actions left", control),
    );
    if (ready) {
      if (!sources.length)
        node.append(h("p", "small muted", "No completed assignments with missed questions yet."));
      for (const task of sources) {
        node.append(
          h("div", "planAction", h("strong", "", task.title), practiceAction(ctx, task, p, issued)),
        );
      }
      node.append(h("h3", "ratioTitle", "Ratio check"));
    }
  }
  if (!ctx.followUp || ready) {
    node.append(
      h(
        "p",
        "muted",
        "Check " +
          p.displayName.split(" ")[0] +
          "’s first answers on unit rates. A missed question can trigger two follow-up questions on ratios.",
      ),
      h("div", "actions left", ready && run, !ctx.followUp && control),
    );
  }
  node.append(
    h(
      "p",
      "small muted",
      grant && !ready
        ? "Revoke and reconnect to use the coach in this session."
        : "This example coach uses fixed rules.",
    ),
    text,
  );
  return node;
}
function accommodationsButton(ctx, person, task = null) {
  const label = task ? "Adjust for this quiz" : "Accommodations";
  const path = task
    ? ctx.root + "/assignments/" + task.id + "/learners/" + person.id
    : ctx.root + "/learners/" + person.id + "/accommodations";
  return button(label, guarded(async () => {
    const saved = await ctx.call(path);
    if (ctx.signal.aborted) return;
    const units = h("select", {}, new Option("Percent", "percent"), new Option("Minutes", "minutes"));
    units.value = task || saved.extraMinutes ? "minutes" : "percent";
    const value = h("input", {
      type: "number", min: 0, step: 1, required: true,
      value: saved.extraPercent || saved.extraMinutes,
    });
    const paste = h("input", { type: "checkbox", checked: saved.allowPaste });
    const timed = !task || !!task.timeLimitMinutes;
    const help = h("p", "small muted");
    const update = () => {
      const percent = units.value === "percent";
      value.max = percent ? 144000 : 1440;
      if (!timed) help.textContent = "This quiz has no timer.";
      else if (task) help.textContent = "Quiz length · " + task.timeLimitMinutes +
        " min. The closing time still applies.";
      else help.textContent = percent
        ? "Enter 50 for time and a half. Extra time rounds up to whole minutes."
        : "Extra minutes apply to timed quizzes. Enter 0 to remove extra time.";
    };
    units.onchange = update;
    update();
    const content = h("div", "stack",
      h("p", "", h("strong", "", person.displayName), task
        ? " · Only this quiz will change."
        : " · Applies to new assignments in every class at this school. Existing assignments stay the same."),
      !task && h("label", "field", "Time unit", units),
      timed && h("label", "field", task ? "Extra minutes" : "Extra time", value),
      help,
      task && !task.blockPaste
        ? h("p", "", "Everyone may paste on this quiz.")
        : h("label", "who", paste, "Allow pasting even when blocked for the class"),
    );
    showDialog(label, content, task ? "Save for this quiz" : "Save accommodations", async () => {
      if (timed && !value.reportValidity()) throw Error("Enter a valid whole number.");
      const amount = value.valueAsNumber;
      const body = {
        extraMinutes: units.value === "minutes" ? amount : 0,
        allowPaste: paste.checked,
      };
      if (!task) body.extraPercent = units.value === "percent" ? amount : 0;
      await ctx.call(path, task ? "PATCH" : "PUT", body);
      await ctx.refresh(task ? "Quiz settings saved." : "Accommodations saved for new assignments.");
    });
  }), "btn secondary");
}

async function learner(ctx, person) {
  const { tasks, status, path } = ctx;
  ctx.chooseStudent(person.id);
  const work = tasks.filter((t) => t.status === "active" && t.learnerIds.includes(person.id));
  const stats = work.map((t) => status(t, person.id));
  return h(
    "div",
    "",
    back(path, ctx.section.title),
    heading(
      person.displayName,
      stats.filter((s) => s.done).length + " of " + work.length + " completed · Score " + average(stats),
      h("div", "assignmentActions", ctx.personal && accommodationsButton(ctx, person), ctx.journal && agentButton(ctx,person), plus(path + "/new/" + person.id), phoneButton(ctx, [person])),
    ),
    h(
      "div",
      "detailsGrid",
      h(
        "section",
        "panel",
        h("div", "band", h("h2", "", "Assignments"), pill(work.length)),
        work.map((task, i) =>
          link(
            path + "/assignment/" + task.id + "/" + person.id,
            [
              h("div", "", h("strong", "", task.title), h("p", "small muted", due(task.dueAt))),
              h("div", "who", statusBadge(stats[i]), icon("next", 16)),
            ],
            "taskrow",
          ),
        ),
        !work.length && empty("No assignments yet"),
        ctx.journal && returnReview(ctx,person),
      ),
      ctx.personal ? ctx.card(person) : await practiceCoach(ctx, person),
    ),
  );
}

export async function teacherPage(ctx) {
  if (!ctx.section)
    return h(
      "div",
      "",
      heading("My classes"),
      empty("No classes assigned", "A school admin can give you access in Class access."),
    );
  const { root, page, detail, call } = ctx;
  ctx.roster = (await all(call, root + "/learners")).sort(nameSort);
  if (page === "new") return composePage(ctx);
  const [tasks, attempts] = await Promise.all([
    all(call, root + "/assignments"),
    all(call, root + "/attempts"),
  ]);
  ctx.tasks = tasks.sort(byRecent);
  ctx.status = (task, id) =>
    studentStatus(
      task,
      attempts.filter((r) => r.learnerId === id),
      id,
    );
  if (page === "assignment") {
    const selected = tasks.find((t) => t.id === detail);
    if (selected) return assignment(ctx, selected);
  }
  if (page === "learner") {
    const student = ctx.roster.find((p) => p.id === detail);
    if (student) return learner(ctx, student);
  }
  if (ctx.classCards && ctx.roster.length) ctx.printPanel = await ctx.classCards(ctx);
  return classHome(ctx);
}

// Resolve a name locally against the teacher's existing roster. The exported
// request is constructed from constant instructions and validated IDs only.
function agentButton(ctx, person) {
  return button("Ask agent", () => {
    const dialog = byId("dialog");
    const input = h("input",{type:"search",autocomplete:"off",spellcheck:false,
      autocapitalize:"off",placeholder:"Search by name or ID","aria-label":"Find student"});
    const results=h("div","pickerResults");
    const details=h("div","pickerDetails");
    const policy=h("p","muted small","Checking agent access…");
    const status=h("p",{role:"status",className:"small"});
    const request=h("textarea",{readOnly:true,rows:5,spellcheck:false,"aria-label":"ID-only request"});
    const intent=h("select",{"aria-label":"Task for agent"},
      new Option("Review progress","progress"),
      new Option("Suggest follow-up practice","practice"),
      new Option("Review tab returns","returns"));
    const copy=button("Copy request",async()=>{
      if(!request.value)return;
      try {
        await navigator.clipboard.writeText(request.value);
        status.textContent="Copied. Paste this into your approved agent’s chat.";
      } catch {
        request.focus();request.select();
        status.textContent="Select and copy the request above.";
      }
    });
    const close=button("Close",()=>dialog.close(),"plain");
    const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    let selected;
    function update() {
      const learnerId=selected?.id,classId=ctx.section.id;
      const action={
        progress:"Use learner_progress and attempts to summarize progress and recommend a next step.",
        practice:"Use attempts and follow_up on the latest completed assignment with errors. Suggest practice and wait for my approval before assigning it.",
        returns:"Use return_activity to summarize the observed timing. Include limitations and do not infer misconduct."
      }[intent.value];
      status.textContent="";
      const ready=!!(action && typeof learnerId==="string" && uuid.test(learnerId) &&
        typeof classId==="string" && uuid.test(classId));
      request.value=ready ? "Open Quiz. "+action+" Use IDs only.\nclassId "+classId+"\nlearnerId "+learnerId : "";
      copy.disabled=!ready;
      if(selected && !ready)status.textContent="The class or student ID is unavailable.";
    }
    function select(p) {
      selected=p;
      results.hidden=true;input.hidden=true;
      details.hidden=false;
      details.replaceChildren(
        h("div","between",h("strong","",p.displayName),button("Change",()=>{search();input.focus()},"plain")),
        h("p","small muted",p.id),h("label","field","Task",intent),
        h("label","field","Request to copy",request),policy,status,
        h("div","actions",copy));
      update();
    }
    function search(){
      selected=null;update();
      input.hidden=false;results.hidden=false;details.hidden=true;
      const q=input.value.trim().toLowerCase();
      const found=ctx.roster.filter(p=>p.displayName.toLowerCase().includes(q)||p.id.toLowerCase().includes(q));
      results.replaceChildren(...found.map(p=>button([
        h("strong","",p.displayName),h("span","small muted",p.id)
      ],()=>select(p),"pickerRow")));
      if(!found.length)results.append(h("p","muted","No matching student in this class."));
    }
    dialog.replaceChildren(h("div","between",h("h2",{id:"dialogTitle"},"Ask agent"),close),
      h("p","small muted","Choose a student in "+ctx.section.title+". Names stay in this view. Nothing is sent automatically."),
      input,results,details);
    intent.onchange=update;input.oninput=search;
    if(person)select(person);else search();
    dialog.showModal();
    if(!person)input.focus();
    dialog.addEventListener("close",()=>{if(dialog.contains(input))dialog.replaceChildren();},{once:true});
    ctx.call("/me").then(me=>{
      policy.textContent=me.agentIdsOnly===true ?
        "Open Quiz sends agents only IDs and structured results." :
        "This request omits names. The school still allows approved agents to read names through the API.";
    }).catch(()=>{policy.textContent="Only IDs are copied. School access restrictions could not be verified.";});
  },"btn secondary");
}

function returnReview(ctx,person){
  const body=h("div","returnData");
  const review=button("Review tab returns",async()=>{
    review.disabled=true;
    body.textContent="Loading…";
    try{
      const report=await ctx.call(ctx.root+"/learners/"+person.id+"/return-activity");
      const seconds=ms=>ms<1000?"<1s":Math.round(ms/1000)+"s";
      body.replaceChildren(
        h("strong","",report.matchedCount+" of "+many(report.answeredCount,"answered question")+" · last 30 days"),
        h("p","small muted",many(report.returnsObserved,"return")+" observed. Counted once per question when an edit or choice followed a return within 10 seconds and the student sent an accepted answer within 60 seconds."),
        ...report.data.map(r=>{
          const task=ctx.tasks.find(t=>t.id===r.assignmentId);
          const number=task?.itemIds.indexOf(r.itemId)+1;
          return h("div","returnRow",
            h("strong","",(task?.title||"Assignment")+(number?" · Q"+number:"")),
            h("div","small muted",new Date(r.submittedAt).toLocaleString()),
            h("div","small","Away "+seconds(r.awayMs)+" · "+(r.editKind==="selection"?"Selected":"Edited")+" "+seconds(r.editMs)+" after return · Sent "+seconds(r.submitMs)+" after return"));
        }),
        h("p","small muted","Screen locks and app switches can hide a quiz. Some events may be missed. This cannot tell you what a student did away from the page."));
      review.textContent="Refresh tab returns";
    }catch{body.textContent="Couldn’t load tab returns. Try again.";}
    finally{review.disabled=false;}
  },"plain");
  return h("div","returnPanel",review,body);
}
