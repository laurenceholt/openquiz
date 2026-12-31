import { deliverySettings } from "./grid.js";
import {
  all,
  avatar,
  back,
  button,
  empty,
  guarded,
  h,
  heading,
  icon,
  itemLabels,
  link,
  many,
  stemText,
  pill,
} from "./ui.js";

import { questionView } from "./student.js";

const stateNames = { NY: "New York", CA: "California" };
const gradeName = (grade) => (/^\d+$/.test(grade) ? "Grade " + grade : grade);
const compare = new Intl.Collator("en", { numeric: true }).compare;
const fmt = (n) => n.toLocaleString("en-US");
function preview(q, call) {
  const content = h("div", "questionPreview");
  const details = h(
    "details",
    "preview",
    h("summary", "", q.variant ? "Preview question" : "Preview response"),
    content,
  );
  details.ontoggle = async () => {
    if (!details.open || details.dataset.loaded) return;
    details.dataset.loaded = "busy";
    content.textContent = "Loading question…";
    try {
      const detail = q.config ? q : await call("/catalog/" + q.id);
      const passage = detail.passageId && await call("/passages/" + detail.passageId);
      content.replaceChildren(questionView({...detail, passage}, true));
      details.dataset.loaded = "yes";
    } catch (err) {
      content.textContent = err.message;
      delete details.dataset.loaded;
    }
  };
  return details;
}

export async function composePage(ctx) {
  const { section, path, root, call, roster, detail } = ctx;
  const [examples, catalog] = await Promise.all([
    all(call, ctx.catalog && !ctx.hosted ? "/items?source=school" : "/items"),
    ctx.catalog ? call("/catalog") : { data: [], standards: [] },
  ]);
  const hasBank = catalog.data.length > 0;
  const standards = new Map(catalog.standards.map((s) => [s.id, s]));
  const codeCounts = new Map();
  for (const s of catalog.standards) codeCounts.set(s.code, (codeCounts.get(s.code) || 0) + 1);
  const labelStates = new Map();
  for (const q of catalog.data) for (const id of q.standardIds) labelStates.set(id, q.state);
  const standardName = (s) =>
    s.code +
    ({ group: " (group)", unresolved: " (unverified)" }[s.kind] || "") +
    (codeCounts.get(s.code) > 1 ? " · " + labelStates.get(s.id) : "");
  const bank = catalog.data.map((q) => {
    const nodes = q.standardIds.map((id) => standards.get(id));
    const codes = nodes.map(standardName);
    const standardCode = nodes[0].code;
    const terms = [
      q.stem,
      q.state,
      stateNames[q.state],
      gradeName(q.grade),
      ...q.labels,
      ...codes,
      ...nodes.map((s) => s.statement),
    ]
      .join(" ")
      .toLowerCase();
    return { ...q, standardCode, codes, terms };
  });
  const exampleItems = examples.map((q) => {
    const id = q.primaryStandardId || q.standardCode;
    if (!standards.has(id))
      standards.set(id, {
        id,
        code: q.standardCode,
        statement: ctx.personal ? "School question" : "Practice example",
      });
    return { ...q, state: "examples", standardIds: [id] };
  });
  const target = roster.find((s) => s.id === detail);
  const recipients = new Set(target ? [target.id] : roster.map((s) => s.id));
  const picked = new Set();
  const working = new Set();
  const title = h("input", {
    type: "text",
    required: true,
    maxLength: 180,
    placeholder: "e.g. Unit rates practice",
  });
  const date = h("input", { type: "date", "aria-label": "Due date" });
  const frame = h("div", "");
  const settings = ctx.delivery ? deliverySettings() : null;
  const count = pill("0 selected");
  const next = button("Continue", showDetails);
  const cards = h("div", "questions");
  const pageSize = 12;
  let offset = 0;
  let chosenOnly = false;
  const resetPage = () => {
    offset = 0;
    showQuestions();
  };
  const search = h("input", {
    type: "search",
    placeholder: "Search questions or skills",
    "aria-label": "Search questions or standards",
    oninput: resetPage,
  });
  const select = (name, handler = resetPage) => h("select", { "aria-label": name, onchange: handler });
  function fill(control, placeholder, values) {
    const saved = control.value;
    control.replaceChildren(
      new Option(placeholder, ""),
      ...values.map(([id, name]) => new Option(name, id)),
    );
    if (values.some(([id]) => id === saved)) control.value = saved;
  }
  const state = select("State", refreshFilters);
  const grade = select("Grade or course", refreshFilters);
  const standard = select("Standard", resetPage);
  const filter = select("Question type");
  fill(filter, "All types", Object.entries(itemLabels));
  fill(
    state,
    "All states",
    [...new Set(bank.map((q) => q.state))].map((x) => [x, stateNames[x] || x]),
  );
  if (hasBank)
    state.append(new Option(ctx.personal ? "School questions" : "Practice examples", "examples"));
  const currentBank = () => (!hasBank ? examples : state.value === "examples" ? exampleItems : bank);
  function refreshFilters() {
    const inState = (hasBank ? currentBank() : []).filter((q) => !state.value || q.state === state.value);
    fill(
      grade,
      "Grade or course",
      [...new Set(inState.map((q) => q.grade))].sort(compare).map((g) => [g, gradeName(g)]),
    );
    const ids = new Set(
      inState.filter((q) => !grade.value || grade.value === q.grade).flatMap((q) => q.standardIds),
    );
    const available = [...ids].map((id) => standards.get(id)).sort((a, b) => compare(a.code, b.code));
    fill(
      standard,
      "All standards",
      available.map((s) => [s.id, standardName(s)]),
    );
    resetPage();
  }

  function resetFilters() {
    search.value = filter.value = state.value = grade.value = standard.value = "";
    chosenOnly = false;
    refreshFilters();
  }
  const summary = h("span", { className: "small resultCount", role: "status" });
  const explanation = h("div", "standardNote");
  const reset = button("Reset filters", resetFilters, "plain small");
  const previous = button(
    "Previous",
    () => {
      offset -= pageSize;
      showQuestions();
      panel.scrollIntoView({ block: "start" });
    },
    "btn secondary",
  );
  const forward = button(
    "Next",
    () => {
      offset += pageSize;
      showQuestions();
      panel.scrollIntoView({ block: "start" });
    },
    "btn secondary",
  );
  const range = h("span", "small muted");
  const paging = h("div", "pageButtons", previous, range, forward);
  const selectedButton = button(
    "View selected",
    () => {
      chosenOnly = !chosenOnly;
      resetPage();
    },
    "plain small",
  );
  const unit = button("Unit rates", () => choose("NY-6.RP.2"), "chip");
  const ratios = button("Ratios", () => choose("6.RP.A.1"), "chip");
  const clear = button(
    "Clear",
    () => {
      picked.clear();
      working.clear();
      chosenOnly = false;
      resetPage();
    },
    "plain small",
  );
  function choose(code) {
    const matches = examples.filter((q) => q.standardCode === code);
    if (new Set([...picked, ...matches.map((q) => q.id)]).size > 100) return;
    for (const q of matches) picked.add(q.id);
    chosenOnly = hasBank;
    resetPage();
  }
  const lookup = new Map([...bank, ...examples].map((q) => [q.id, q]));

  function labels(q) {
    return [
      q.state && q.state !== "examples"
        ? stateNames[q.state] || q.state
        : hasBank
          ? ctx.personal
            ? "School question"
            : "Practice set"
          : null,
      gradeName(q.grade),
      q.codes?.join(" · ") || q.standardCode,
      itemLabels[q.itemType],
      q.variant && "Variant " + q.variant,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function card(q) {
    const box = h("input", {
      type: "checkbox",
      checked: picked.has(q.id),
      onchange: () => {
        if (box.checked) picked.add(q.id);
        else {
          picked.delete(q.id);
          working.delete(q.id);
        }
        if (chosenOnly) {
          if (!picked.size) chosenOnly = false;
          showQuestions();
        } else updateCount();
      },
    });
    return h(
      "div",
      "bankitem",
      h(
        "label",
        "questionlabel",
        box,
        h("span", "questionCopy", h("span", "meta", labels(q)), h("span", "qtext", stemText(q))),
      ),
      preview(q, call),
    );
  }
  function showQuestions() {
    const query = search.value.trim().toLowerCase();
    const results = chosenOnly
      ? [...picked].map((id) => lookup.get(id))
      : currentBank().filter(
          (q) =>
            (!state.value || q.state === state.value) &&
            (!grade.value || q.grade === grade.value) &&
            (!standard.value || q.standardIds?.includes(standard.value)) &&
            (!filter.value || filter.value === q.itemType) &&
            (!query ||
              (q.terms || [q.stem, q.standardCode, gradeName(q.grade)].join(" ").toLowerCase()).includes(
                query,
              )),
        );
    if (offset >= results.length) offset = Math.max(0, offset - pageSize);
    const end = Math.min(offset + pageSize, results.length);
    cards.replaceChildren(...results.slice(offset, end).map(card));
    if (!results.length)
      cards.append(
        empty("No matching questions", !hasBank && !examples.length
          ? catalog.message || "There are no questions yet. Add a school question or connect a question bank."
          : "No questions match these filters. Try a different grade, standard or type."),
        button("Show all questions", resetFilters, "plain showAll"),
      );
    summary.textContent =
      fmt(results.length) + (chosenOnly ? " selected" : results.length === 1 ? " question" : " questions");
    previous.disabled = offset === 0;
    forward.disabled = end >= results.length;
    paging.hidden = results.length <= pageSize;
    range.textContent = fmt(offset + 1) + "–" + fmt(end) + " of " + fmt(results.length);
    const selected = standards.get(standard.value);
    explanation.hidden = chosenOnly || !selected;
    explanation.textContent = selected ? selected.code + " · " + selected.statement : "";
    reset.hidden = !(query || grade.value || state.value || standard.value || filter.value);
    for (const el of [filters, sets]) el.hidden = chosenOnly;
    selectedButton.textContent = chosenOnly ? "Back to results" : "View selected";
    updateCount();
  }
  function updateCount() {
    count.textContent = picked.size + (picked.size === 100 ? " selected · limit reached" : " selected");
    next.disabled = !picked.size;
    clear.hidden = !picked.size;
    selectedButton.hidden = !picked.size;
    for (const box of cards.querySelectorAll(".questionlabel input"))
      box.disabled = !box.checked && picked.size >= 100;
    for (const [chip, code] of [
      [unit, "NY-6.RP.2"],
      [ratios, "6.RP.A.1"],
    ]) {
      chip.disabled =
        new Set([...picked, ...examples.filter((q) => q.standardCode === code).map((q) => q.id)]).size >
        100;
    }
  }
  const filters = h(
    "div",
    "filters" + (hasBank ? " catalogFilters" : ""),
    h("label", "search", icon("search"), search),
    hasBank && [state, grade, standard],
    filter,
  );
  const sets = h("div", "presets", h("span", "small muted", "Add a practice set"), unit, ratios);
  const panel = h(
    "div",
    "panel picker",
    filters,
    explanation,
    h("div", "catalogBand", h("div", "catalogResults", summary, reset), !ctx.personal && sets),
    cards,
    paging,
  );
  function start() {
    frame.replaceChildren(
      back(path, section.title),
      heading("Choose questions", section.title + " · Step 1 of 2"),
      panel,
      h("div", "bar", count, selectedButton, clear, next),
      hasBank &&
        h(
          "p",
          "bankNote small muted",
          "Select a question to add it to the assignment. Use Preview to see the student view.",
        ),
    );
    showQuestions();
    window.scrollTo(0, 0);
  }
  refreshFilters();
  let suggestedTitle = "";
  const key = crypto.randomUUID();
  function showDetails() {
    const selected = Array.from(picked, (id) => lookup.get(id));
    const offerWork = ctx.personal && selected.some((q) => q.itemType !== "WrittenResponse");
    const summary = h("summary", "");
    function describeSelection() {
      const status = working.size ? "on for " + working.size : "off";
      summary.textContent = many(selected.length, "question") + " selected" +
        (offerWork ? " · “Show your work” " + status : "");
    }
    describeSelection();
    function selectedQuestion(q, index) {
      const row = h("li", "", h("span", "meta", labels(q)), stemText(q));
      if (!offerWork || q.itemType === "WrittenResponse") return row;
      const box = h("input", {
        type: "checkbox",
        name: "allowWorking",
        checked: working.has(q.id),
        "aria-label": "Let students show their work on question " + (index + 1),
        onchange: () => {
          if (box.checked) working.add(q.id);
          else working.delete(q.id);
          describeSelection();
        },
      });
      row.append(h("label", "checkrow", box, "Let students show their work"));
      return row;
    }
    if (!title.value || title.value === suggestedTitle) {
      const codes = new Set(selected.map((q) => q.standardCode));
      suggestedTitle =
        codes.size === 1
          ? {
              "NY-6.RP.2": "Unit rates",
              "6.RP.A.1": "Understanding ratios",
              "5.NF.B.3": "Dividing whole numbers",
              "5.NF.B.7": "Dividing by unit fractions",
              "4.OA.A.2": "Multiplication review",
            }[selected[0].standardCode] || "Math practice"
          : "Math practice";
      title.value = suggestedTitle;
    }
    const submit = h("button", { className: "btn", type: "submit" }, "Assign");
    const who = h("span", "small muted");
    const autoEnroll = h("input", { type: "checkbox" });
    const whole = h("input", {
      type: "checkbox",
      onchange: () => {
        for (const box of boxes) {
          box.checked = whole.checked;
          if (box.checked) recipients.add(box.value);
          else recipients.delete(box.value);
        }
        update();
      },
    });
    const boxes = roster.map((p) =>
      h("input", {
        type: "checkbox",
        value: p.id,
        checked: recipients.has(p.id),
        onchange: (e) => {
          if (e.target.checked) recipients.add(p.id);
          else recipients.delete(p.id);
          update();
        },
      }),
    );
    function update() {
      const total = recipients.size;
      whole.checked = total === roster.length;
      autoEnroll.disabled = !whole.checked;
      if (!whole.checked) autoEnroll.checked = false;
      whole.indeterminate = total > 0 && total < roster.length;
      who.textContent = many(total, "student") + " · " + many(selected.length, "question");
      submit.disabled = !total || !title.value.trim();
    }
    title.oninput = update;
    const send = guarded(async () => {
      if (!recipients.size || !title.value.trim()) return;
      const request = {
        title: title.value.trim(),
        ...settings?.options(),
        ...(whole.checked && autoEnroll.checked && { autoEnroll: true }),
        itemIds: [...picked],
        ...(offerWork && { workingItemIds: [...picked].filter((id) => working.has(id)) }),
        ...(whole.checked ? { wholeClass: true } : { learnerIds: [...recipients] }),
      };
      if (date.value) request.dueAt = new Date(date.value + "T23:59:59").toISOString();
      const task = await call(root + "/assignments", "POST", request, key);
      const student = ctx.members.find((p) => p.role === "student" && task.learnerIds.includes(p.id));
      if (student) ctx.chooseStudent(student.id);
      const audience =
        task.learnerIds.length === 1 && student ? student.name : many(task.learnerIds.length, "student");
      ctx.go(path + "/assignment/" + task.id, [
        "Assigned to " + audience + ". ",
        student && link("#student/" + student.id, "View as " + student.name),
      ]);
    });
    frame.replaceChildren(
      button("Questions", start, "back plain", "back"),
      heading("Assignment details", section.title + " · Step 2 of 2"),
      h(
        "form",
        { onsubmit: send },
        h(
          "div",
          "detailsGrid",
          h(
            "section",
            "panel padded stack",
            h("label", "field", "Assignment name", title),
            settings?.view,
            h("label", "field", "Due date (optional)", date),
            h(
              "details",
              "selectedItems",
              summary,
              offerWork && h("p", "small muted",
                "Students can add optional steps to the questions you check. Only the final answer is scored."),
              h("ol", "", selected.map(selectedQuestion)),
            ),
          ),
          h(
            "section",
            "panel recipients",
            h("div", "band", h("h2", "", "Assign to"), pill(section.title)),
            h("label", "checkrow all", whole, "Whole class"),
            ctx.personal && h("label", "checkrow", autoEnroll, "Include students who join before this assignment closes"),
            roster.map((p, i) => h("label", "checkrow", boxes[i], avatar(p.displayName), p.displayName)),
          ),
        ),
        h("div", "bar", who, submit),
      ),
    );
    update();
    window.scrollTo(0, 0);
  }
  start();
  return frame;
}
