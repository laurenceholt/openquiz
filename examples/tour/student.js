import { reader } from "./speech.js";
import { highFive } from "./open-quiz-motion.js";
import {
  startScreen,
  setupPlayer,
  autosave,
  retryRequest,
  responseFrom,
  restore,
  messages,
} from "./player.js";
import {
  all,
  answerReview,
  solutionView,
  showDialog,
  answerLetter,
  back,
  byRecent,
  button,
  due,
  empty,
  h,
  heading,
  icon,
  isMathWriting,
  link,
  many,
  math,
  mathSubject,
  passageText,
  stemText,
  questionBody,
  questionLabel,
  pill,
} from "./ui.js";

const isFinished = (task) => task.finished || task.answeredCount === task.itemCount;

function practiceCard({ task, section }, base) {
  const done = isFinished(task);
  const inactive = task.paused || (done && task.hasWork === false);
  const started = task.answeredCount > 0;
  const description =
    started && !done
      ? task.answeredCount + " of " + task.itemCount + " answered"
      : many(task.itemCount, "question");
  const content = [
      h(
        "span",
        "tile " + (done ? "mint" : "blue"),
        icon(done ? "check" : "paper", 22),
      ),
      h(
        "div",
        "grow",
        h("strong", "", task.title),
        h(
          "p",
          "small muted",
          section.title,
          " · ",
          task.mode === "assessment" ? "Assessment · " : "",
          description,
          task.timeLimitMinutes &&
            " · " + (task.timeLimitMinutes + task.extraMinutes) + " min",
        ),
        !done &&
          h("span", "small deadline", icon("calendar", 15), due(task.dueAt)),
      ),
      done
        ? h(
            "span",
            "resultLink",
            h(
              "strong",
              "",
              !task.itemCount ? "No score" : task.waitingForTeacher ? "Waiting for your teacher" : task.correctCount === null
                ? "Submitted"
                : (task.pointsEarned ?? task.correctCount) + " / " + (task.pointsPossible ?? task.itemCount),
            ),
            !inactive && ["Review", icon("next", 15)],
          )
        : task.paused ? pill("Paused", "started")
        : h("span", "btn", started ? "Resume" : "Start", icon("arrow", 17)),
    ];
  return inactive ? h("div", "practiceCard", content)
    : link(base + "/" + section.id + "/practice/" + task.id, content, "practiceCard");
}
function teacherComment(text) {
  return text && h("p", "rubricText padded", h("strong", "", "Teacher comment · "), text);
}
function result(ctx, task, items) {
  const written = items.some((i) => i.itemType === "WrittenResponse");
  const n = written ? task.pointsEarned : task.correctCount,
    total = written ? task.pointsPossible : task.itemCount;
  if (!total) return h("div", "narrow", back(ctx.base, "My assignments"), h("h1", "", task.title), h("p", "", "No questions remain. There is no score for this assignment."));
  if (n === null)
    return h(
      "div",
      "narrow",
      back(ctx.base, "My assignments"),
      h(
        "section",
        "gradeBanner",
        h(
          "div",
          "",
          h("p", "over", "Submitted"),
          h("h1", "", task.title),
          h("p", "", task.waitingForTeacher ? "Waiting for your teacher" : "Your teacher will release the results."),
        ),
      ),
      items.flatMap((q, i) => task.solutions?.[q.id] ? [
        answerReview(q, task.responses.find(r => r.itemId === q.id), i + 1, task.solutions[q.id]),
      ] : []),
    );
  return h(
    "div",
    "narrow",
    back(ctx.base, "My assignments"),
    h(
      "section",
      "gradeBanner",
      h(
        "div",
        "",
        h("p", "over", "Assignment complete"),
        h("h1", "", task.title),
        h("p", "", n + " of " + total + (written ? " points" : " correct on the first try")),
      ),
      h("div", "scoreCircle", Math.round((100 * n) / total) + "%"),
    ),
    teacherComment(task.comments?.quiz),
    h(
      "section",
      "panel",
      h(
        "div",
        "band",
        h("h2", "", "Your answers"),
        pill(many(items.length, "question")),
      ),
      items.map((q, i) => [
        answerReview(
          q.passageId && items[i-1]?.passageId !== q.passageId
            ? {...q, passage: task.passages?.[q.passageId]} : q,
          task.responses.find((r) => r.itemId === q.id),
          i + 1,
          task.solutions?.[q.id],
        ),
        teacherComment(task.comments?.[q.id]),
        messages[task.feedback?.[q.id]] &&
          h("p", "padded", messages[task.feedback[q.id]]),
      ]),
    ),
    link(ctx.base, ["My assignments", icon("arrow")], "btn end"),
  );
}
function formatHint(forms) {
  if (forms.length === 1 && forms[0] === "decimal")
    return "Write your answer as a decimal.";
  if (forms.length === 1 && forms[0] === "fraction")
    return "Use / between the numerator and denominator.";
  if (forms.length === 1 && forms[0] === "mixed")
    return "Use a space after the whole number and / for the fraction.";
  return "Use / for fractions and a space after the whole number in mixed numbers.";
}
function numberEntry(item) {
  const c = item.config,
    algebra = c.input === "algebra";
  const forms = c.forms || [];
  const fractions =
    algebra || forms.some((x) => x === "mixed" || x === "fraction");
  const input = h("input", {
    type: "text",
    name: "number",
    required: true,
    maxLength: algebra ? 180 : 64,
    autocomplete: "off",
    spellcheck: false,
    autocapitalize: "off",
    inputMode: algebra
      ? "text"
      : forms.length === 1 && forms[0] === "integer"
        ? "numeric"
        : "decimal",
    placeholder: algebra
      ? ""
      : forms.length === 1
        ? {
            mixed: "Enter a mixed number",
            decimal: "Enter a decimal",
            fraction: "Enter a fraction",
          }[forms[0]] || "Enter a number"
        : "Enter a number",
  });
  const display = h("span", { className: "prettyValue", "aria-hidden": true });
  const render = () => {
    const parts = math(input.value);
    display.replaceChildren(
      ...(parts.some((x) => typeof x !== "string") ? parts : []),
    );
  };
  input.addEventListener("input", render);
  input.addEventListener("change", render);
  const key = (symbol, text, description) =>
    h(
      "button",
      {
        type: "button",
        className: "mathKey",
        "aria-label": description,
        onpointerdown: (event) => event.preventDefault(),
        onclick: () => {
          if (
            input.disabled ||
            input.value.length -
              (input.selectionEnd - input.selectionStart) +
              text.length >
              input.maxLength
          )
            return;
          input.focus({ preventScroll: true });
          input.setRangeText(
            text,
            input.selectionStart,
            input.selectionEnd,
            "end",
          );
          input.dispatchEvent(new Event("input", { bubbles: true }));
        },
      },
      symbol,
    );
  return [
    h(
      "label",
      "field number",
      math(c.unit || "Your answer"),
      h("span", "mathEntry", input, display),
    ),
    h(
      "div",
      { className: "mathKeys", role: "group", "aria-label": "Math shortcuts" },
      key("−", "-", "Minus"),
      fractions &&
        key(
          h("span", "fractionKey", h("span", "", "a"), h("span", "", "b")),
          "/",
          "Fraction bar",
        ),
      forms.includes("mixed") && key("Space", " ", "Space after whole number"),
      algebra && [
        key("×", "*", "Multiply"),
        key("x²", "^", "Power"),
        key("(", "(", "Open parenthesis"),
        key(")", ")", "Close parenthesis"),
        key("=", "=", "Equals"),
      ],
    ),
    h(
      "p",
      "small muted",
      algebra
        ? "Use ^ for a power, * for multiplication and / for division."
        : forms.length === 1 && forms[0] === "integer"
          ? "Enter an integer."
          : formatHint(forms),
    ),
  ];
}

function writtenEntry(item, optional = false) {
  const field = h("textarea", { name: optional ? "" : "writing", rows: optional ? 4 : 7, maxLength: 8192, required: !optional,
    autocomplete: "off", spellcheck: false, autocorrect: "off" });
  const label = h("label", "field", optional
    ? h("span", "small muted", "Your teacher can see your steps. Only your answer is scored.")
    : "Your response · " + many(item.config.maxPoints, "point"), field);
  const entry = h("div", "writtenEntry", label);
  if (!isMathWriting(item)) return entry;

  // Keep one plain-text answer for typing, autosave, marking and export.
  const preview = h("div", "stepsPreview rubricText");
  const update = () => {
    const parts = math(field.value);
    preview.replaceChildren(...(parts.some(p => typeof p !== "string")
      ? [h("strong", "small muted", "Preview"), ...parts] : []));
  };
  field.oninput = field.onchange = update;
  const insert = value => {
    if (field.value.length + value.length - (field.selectionEnd - field.selectionStart) > field.maxLength) {
      field.setCustomValidity("Shorten your response before adding more math.");
      field.reportValidity();
      field.setCustomValidity("");
      return;
    }
    field.setRangeText(value, field.selectionStart, field.selectionEnd, "end");
    field.focus({preventScroll:true});
    field.dispatchEvent(new Event("input", {bubbles:true}));
  };
  // Keep the dialog inside the player so its normal paste policy applies.
  const fraction = () => {
    const {selectionStart, selectionEnd} = field;
    const box = name => h("input", {type:"text", "aria-label":name, maxLength:64, placeholder:name, autocomplete:"off"});
    const top = box("Numerator"), bottom = box("Denominator");
    top.value = field.value.slice(selectionStart, selectionEnd).slice(0, 64);
    const warning = h("p", {className:"error", role:"alert"});
    const operand = text => /^[0-9.]+$|^[a-zπθ]$/i.test(text) ? text : "(" + text + ")";
    const add = () => {
      const a = top.value.trim(), b = bottom.value.trim();
      const value = operand(a) + "/" + operand(b);
      if (!a || !b || !math(value)[0]?.querySelector?.("mfrac")) {
        warning.textContent = "Enter a numerator and denominator without extra fraction bars.";
        return;
      }
      dialog.close();
      field.setSelectionRange(selectionStart, selectionEnd);
      insert(value);
    };
    const dialog = h("dialog", {
      "aria-label":"Insert fraction",
      onclose: () => dialog.remove(),
      oncancel: () => field.setSelectionRange(selectionStart, selectionEnd),
      oninput: e => e.stopPropagation(),
      onkeydown: e => {
        if (e.key !== "Enter" || e.target.tagName !== "INPUT" || e.isComposing) return;
        e.preventDefault();
        if (e.target === top) bottom.focus();
        else add();
      },
    }, h("h2", "", "Fraction"), h("div", "fractionParts", top, bottom), warning,
      h("div", "actions", button("Cancel", () => { dialog.close(); field.setSelectionRange(selectionStart, selectionEnd); }, "btn secondary"), button("Insert fraction", add)));
    entry.append(dialog);
    dialog.showModal();
    (top.value ? bottom : top).focus();
  };
  const key = (name, face, action) => h("button", {
    type:"button", className:"mathKey", "aria-label":name, onclick:action,
    onpointerdown: e => e.preventDefault(),
  }, face);
  entry.prepend(h("div", {className:"mathKeys",role:"group","aria-label":"Math symbols"},
    key("Fraction", h("span", "fractionKey", h("span", "", "a"), h("span", "", "b")), fraction),
    key("Multiply", "×", () => insert("×")), key("Divide", "÷", () => insert("÷"))));
  entry.append(preview);
  return entry;
}

function inputs(item) {
  const { config: c } = item;
  if (item.itemType === "WrittenResponse") return writtenEntry(item);
  if (item.itemType === "ShortAnswer" && c.input === "text")
    return h("label", "field", "Your answer", h("input", {
      name: "text", type: "text", required: true, maxLength: 256,
      autocomplete: "off", autocapitalize: "off", spellcheck: false, autocorrect: "off",
    }));
  if (item.itemType === "ShortAnswer") return numberEntry(item);
  if (
    item.itemType === "Matching" &&
    (item.layout ||
      Object.values(c.options).some((v) =>
        mathSubject(item) && math(v).some((n) => typeof n !== "string"),
      ))
  ) {
    return h(
      "div",
      {
        className: "figureScroll",
        role: "region",
        tabIndex: 0,
        "aria-label": "Matching answers",
      },
      h(
        "table",
        "matchGrid",
        h(
          "thead",
          "",
          h(
            "tr",
            "",
            h("th", "", mathSubject(item) ? math(c.rowHeading || "") : c.rowHeading || ""),
            (c.order || Object.keys(c.options)).map((key) =>
              h("th", { scope: "col" }, questionLabel(item, key)),
            ),
          ),
        ),
        h(
          "tbody",
          "",
          (c.targetOrder || Object.keys(c.targets)).map((row) =>
            h(
              "tr",
              "",
              h("th", { scope: "row" }, questionLabel(item, row, "targets")),
              (c.order || Object.keys(c.options)).map((key) =>
                h(
                  "td",
                  "",
                  h(
                    "label",
                    "",
                    h("input", {
                      type: "radio",
                      name: row,
                      value: key,
                      required: true,
                      "aria-label": c.targets[row] + " · " + c.options[key],
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
  if (item.itemType === "Matching")
    return Object.keys(c.targets).map((key) =>
      h(
        "label",
        "matching",
        questionLabel(item, key, "targets"),
        h(
          "select",
          { name: key, required: true },
          new Option("Choose a rate", ""),
          Object.entries(c.options).map(
            ([value, name]) => new Option(name, value),
          ),
        ),
      ),
    );
  const single = item.itemType === "MultipleChoice";
  return [
    h(
      "p",
      "helptext",
      single
        ? "Choose one answer"
        : c.min === c.max
          ? "Choose " + c.min + " answers"
          : "Choose all that apply",
    ),
    (c.order || Object.keys(c.options)).map((key, position) =>
      h(
        "label",
        "oq-answer option",
        h("input", {
          type: single ? "radio" : "checkbox",
          name: "option",
          value: key,
        }),
        h("span", "oq-letter", answerLetter(position)),
        questionLabel(item, key),
      ),
    ),
  ];
}
export function questionView(item, preview = false, includeWorking = true) {
  return h(
    "fieldset",
    { disabled: preview },
    item.layout || item.passage
      ? [h("legend", "visuallyHidden", "Question"), questionBody(item)]
      : h("legend", "", stemText(item)),
    inputs(item),
    includeWorking && item.config.allowWorking === true && h("details", "optionalWork",
      h("summary", "", "Show your work (optional)"),
      writtenEntry(item, true),
    ),
  );
}
async function take(ctx) {
  const path = ctx.root + "/practice/" + ctx.detail;
  const screen = await startScreen(ctx, path);
  if (screen) return screen;
  const task = await ctx.call(path);
  if (task.finished) return result(ctx, task, task.items);
  // This visual milestone is deliberately independent of the first-attempt score.
  // Start from visible results only. A retry never increments the reported score.
  let rights = task.responses.filter((r) => r.correct === true).length;
  const frame = h("div", "");
  // Keep the passage mounted when only the question changes. This preserves
  // the reader's scroll position and selection without duplicating the text.
  let reading = null;
  const speech = task.readAloud === false ? null : reader(ctx.signal);
  const { clock, note, stop, signal } = setupPlayer(ctx, frame, task, path);
  // A skipped form retains its controls and its own serialized draft writer.
  // Coming back during an outage must not create a second writer at version 0.
  const skipped = new Map();
  const deferred = task.mode === "assessment" ||
    task.scoreRelease === "manual" || task.scoreRelease === "complete" ||
    task.items.some(q => q.itemType === "WrittenResponse");
  const build = (index, retry) => {
    const item = task.items[index];
    const error = h("div", { className: "error", role: "alert" });
    const submit = h(
      "button",
      { type: "submit", className: "btn" },
      deferred
        ? "Submit answer"
        : task.maxAttempts > 1
          ? "Check answer"
          : task.answeredCount + 1 === task.itemCount
            ? "Submit & finish"
            : "Submit & next",
      icon("arrow"),
    );
    const form = h(
      "form",
      "panel player",
      questionView(item),
      error,
      h("div", "playActions", link(ctx.base, "Exit", "plain"), submit),
    );
    // Native Tab scrolling can consider a control visible underneath the
    // sticky action row. Check its full label after the browser moves focus.
    const bar = form.querySelector(".playActions");
    function reveal(el) {
      const rect = el.getBoundingClientRect();
      const bottom = Math.min(innerHeight, bar.getBoundingClientRect().top) - 8;
      if (rect.bottom > bottom || rect.top < 0) el.scrollIntoView({ block: "center" });
    }
    form.addEventListener("focusin", ({target}) => {
      if (bar.contains(target) || getComputedStyle(bar).position !== "sticky") return;
      requestAnimationFrame(() => {
        if (target.matches(":focus-within")) reveal(target.closest(".oq-answer") || target);
      });
    });
    function showError(message) {
      error.textContent = message;
      reveal(error);
    }
    if (document.documentElement.dataset.journal && item.itemType === "ShortAnswer" && item.config.input !== "text") {
      // The plain field remains usable during loading, on unsupported browsers
      // and if a browser blocks the optional editor.
      import("./editor.js").then(({enhance}) => requestAnimationFrame(() => {
        if (form.isConnected) enhance(form,item.config,task.blockPaste);
      })).catch(()=>{});
    }
    speech?.attach(form, mathSubject(item));
    form.dataset.assignmentId = task.id;
    form.dataset.itemId = item.id;
    form.dataset.classId = ctx.section?.id || "";
    const draft = task.drafts?.find((d) => d.itemId === item.id);
    const status = h("span", { className: "muted small", role: "status" });
    form.querySelector(".playActions").prepend(status);
    if (!retry) restore(form, item, draft?.answer, draft?.working);
    if (draft && !retry)
      form
        .querySelector('input[name="number"],textarea[name="writing"]')
        ?.dispatchEvent(new Event("change"));
    const saver =
      ctx.delivery && !retry
        ? autosave(ctx, path, form, item, draft, status, task.runNumber, signal)
        : null;
    let last;
    form.oninput = () => {
      if (submit.disabled) return;
      error.textContent = "";
      last = null;
      saver?.input();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      speech?.stop();
      const payload = responseFrom(form, item);
      const { answer } = payload;
      if (
        Array.isArray(answer) &&
        (!answer.length ||
          answer.length < item.config.min ||
          answer.length > item.config.max)
      ) {
        showError(
          item.config.min === item.config.max && item.config.min > 1
            ? "Select exactly " + item.config.min + " answers."
            : "Choose an answer to continue.",
        );
        return;
      }
      submit.disabled = true;
      form.querySelector("fieldset").disabled = true;
      last ??= crypto.randomUUID();
      let confirmed = false;
      try {
        await saver?.submit();
        signal.throwIfAborted();
        if (ctx.journal) form.dispatchEvent(new CustomEvent("oq:sending", {bubbles:true, detail:last}));
        // Every retry must send the same answer with the same submission ID.
        const body = {
          itemId: item.id,
          submissionId: last,
          ...(task.runNumber > 1 && { runNumber: task.runNumber }),
          ...payload,
        };
        status.textContent = "Submitting…";
        const scored = await retryRequest(signal, status, () =>
          ctx.call(path + "/responses", "POST", body),
        );
        confirmed = true;
        skipped.delete(item.id);
        form.querySelector(".questionJump")?.remove();
        if (
          scored.attemptNumber > 1 ||
          (ctx.delivery && task.answeredCount + 1 === task.itemCount)
        ) {
          // Another device may already have submitted the first answer.
          status.textContent = "Answer saved";
          const current = await retryRequest(
            signal, status, () => ctx.call(path),
            "Answer saved. We'll keep trying to load your results.",
          );
          Object.assign(task, current);
        } else {
          task.responses.push({
            itemId: item.id,
            ...payload,
            correct: scored.correct,
          });
          task.answeredCount++;
          if (scored.correct) task.correctCount++;
        }
        if (frame.isConnected && form.isConnected && !ctx.signal.aborted) {
          const visible =
            task.mode === "practice" && typeof scored.correct === "boolean";
          if (visible && scored.correct && ++rights % 4 === 0) {
            const title = h("h2", { tabIndex: -1 }, "High five!");
            const keep = h(
              "button",
              {
                type: "button",
                className: "btn",
                onclick: () => {
                  show();
                  frame.querySelector("h1")?.focus();
                },
              },
              "Keep going",
            );
            form.replaceWith(
              h(
                "section",
                "panel oq-celebration",
                highFive(),
                solutionView(item, scored.solution),
                title,
                h("p", "", "You got four right."),
                keep,
              ),
            );
            title.focus();
            return;
          }
          if ((visible && task.maxAttempts > 1) ||
              (task.mode === "practice" && scored.solution && task.answeredCount < task.itemCount)) {
            if (visible) for (const input of form.querySelectorAll(
              ".oq-answer > input:checked",
            )) {
              const row = input.parentElement;
              row.classList.add(scored.correct ? "is-right" : "is-wrong");
              const mark = icon(scored.correct ? "check" : "close", 28);
              mark.classList.add("oq-mark");
              row.append(
                mark,
                h(
                  "span",
                  "visuallyHidden",
                  scored.correct ? "Right" : "Not yet",
                ),
              );
            }
            const canRetry =
              visible && !scored.correct && scored.attemptNumber < task.maxAttempts;
            const actions = form.querySelector(".playActions");
            if (scored.solution) actions.before(solutionView(item, scored.solution));
            actions.replaceChildren(
              h(
                "strong",
                { role: "status" },
                !visible ? "Submitted." : scored.correct ? "That’s right." : "Not yet.",
              ),
              ...(canRetry
                ? [
                    h(
                      "button",
                      {
                        className: "btn secondary",
                        type: "button",
                        onclick: () => show(index, true),
                      },
                      "Try again",
                    ),
                  ]
                : []),
              h(
                "button",
                { className: "btn", type: "button", onclick: () => show() },
                "Continue",
              ),
            );
            return;
          }
          show();
          window.scrollTo(0, 0);
          frame.querySelector("h1")?.focus({ preventScroll: true });
        }
      } catch (err) {
        if (signal.aborted) return;
        if (confirmed) {
          status.textContent = "Answer saved";
          showError(err.message);
          return;
        }
        status.textContent = "";
        form.querySelector("fieldset").disabled = false;
        submit.disabled = false;
        showError(err.message);
      }
    };
    return { form, submit };
  };

  const show = (target, retry = false) => {
    speech?.stop();
    const answered = new Set(task.responses.map(r => r.itemId));
    const left = task.items.flatMap((q, i) => answered.has(q.id) ? [] : [i]);
    const index = target ?? left[0];
    if (index == null) {
      stop();
      frame.replaceChildren(result(ctx, task, task.items));
      window.scrollTo(0, 0);
      return;
    }
    const item = task.items[index];
    const view = skipped.get(item.id) ?? build(index, retry);
    const {form, submit} = view;
    form.querySelector(".questionJump")?.remove();
    if (!retry && (task.itemCount > 1 || task.finished === false)) {
      if (!deferred && !(task.maxAttempts > 1))
        submit.firstChild.textContent = left.length === 1 ? "Submit & finish" : "Submit & next";
      const jump = (i) => {
        if (signal.aborted || submit.disabled) return;
        skipped.set(item.id, view);
        show(i);
        frame.querySelector("h1")?.focus({preventScroll:true});
        window.scrollTo(0,0);
      };
      const next = left.find(i => i > index) ?? left[0];
      const count = left.length + " unanswered";
      const nav = h("div", "between questionJump",
        left.length === 1 ? h("span", "small muted", count) :
          h("details", "", h("summary", "", count),
            h("div", "actions", left.map(i => i === index
              ? pill("Question " + (i+1) + " · here")
              : button("Question " + (i+1), () => jump(i), "btn secondary small")))),
        h("div", "actions",
          left.length > 1 && button("Skip", () => jump(next), "plain"),
          task.finished === false && button("Finish · " + left.length + " blank", () => {
            if (signal.aborted || submit.disabled) return;
            speech?.stop();
            const ok = showDialog("Hand in your quiz?",
              h("p", "", many(left.length, "question") + (left.length === 1 ? " is" : " are") +
                " blank. Only submitted answers count. Blank questions and drafts earn 0 points. You can’t go back after handing in."),
              "Hand in", async () => {
                signal.throwIfAborted();
                await ctx.call(path + "/finish", "POST", {
                  runNumber: task.runNumber, blankCount: left.length,
                });
                stop();
                await ctx.refresh();
              });
            const dialog = ok.closest("dialog");
            const dismiss = () => dialog.close();
            signal.addEventListener("abort", dismiss, { once: true });
            dialog.addEventListener("close", () => signal.removeEventListener("abort", dismiss), { once: true });
          }, "plain")));
      form.querySelector(".playActions").before(nav);
    }
    const position = "Question " + (index + 1) + " of " + task.itemCount;
    const passage = task.passages?.[item.passageId];
    if (passage && reading?.id === item.passageId) {
      reading.counter.textContent = position;
      reading.meter.value = task.answeredCount;
      reading.slot.replaceChildren(form);
      return;
    }
    const counter = h("span", { "aria-live": "polite" }, position);
    const meter = h("progress", {
      max: task.itemCount, value: task.answeredCount, "aria-label": "Questions answered",
    });
    const slot = passage && h("div", "readingQuestion", form);
    reading = passage ? { id: item.passageId, slot, counter, meter } : null;
    frame.replaceChildren(
      h(
        "div",
        passage ? "quizStage withReading" : "narrow quizStage",
        back(ctx.base, "My assignments"),
        h("h1", { tabIndex: -1 }, task.title),
        h(
          "div",
          "qprogress",
          counter, meter, clock,
        ),
        passage ? h("div", "readingSet",
          h("article", { className: "panel sharedReading", tabIndex: 0, "aria-label": passage.title },
            h("h2", "", passage.title), h("p", "", passageText(passage.text))),
          slot,
        ) : form,
        note,
      ),
    );
  };
  show();
  return frame;
}

export async function studentPage(ctx) {
  if (ctx.section && ctx.page === "practice" && ctx.detail) return take(ctx);
  const rows = (
    await Promise.all(
      ctx.classes.map(async (section) =>
        (await all(ctx.call, "/classes/" + section.id + "/practice")).map(
          (task) => ({ section, task }),
        ),
      ),
    )
  ).flat();
  const finished = rows.filter(
    (r) => isFinished(r.task),
  );
  const todo = rows.filter((r) => !isFinished(r.task));
  todo.sort((a, b) => byRecent(a.task, b.task));
  finished.sort((a, b) => byRecent(a.task, b.task));
  const group = (name, entries, emptyMessage) =>
    h(
      "section",
      "group",
      h("div", "who", h("h2", "", name), pill(entries.length)),
      entries.length
        ? entries.map((row) => practiceCard(row, ctx.base))
        : empty(emptyMessage),
    );
  return h(
    "div",
    "narrow",
    heading(
      "My assignments",
      ctx.account.name + " · " + ctx.classes.map((c) => c.title).join(", "),
    ),
    group("To do", todo, "You’re all caught up."),
    group(
      "Completed",
      finished,
      "Your scores will appear here after you finish an assignment.",
    ),
  );
}
