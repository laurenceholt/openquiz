import {
  all,
  guarded,
  avatar,
  button,
  empty,
  h,
  heading,
  icon,
  many,
  nameSort,
  pill,
  showDialog,
} from "./ui.js";

export async function adminPage({
  call,
  classes,
  refresh,
  journal,
  account,
  personal,
}) {
  const teachers = (await all(call, "/admin/teachers")).sort(nameSort);
  if (personal && !teachers.some((p) => p.id === account.id))
    teachers.unshift({ id: account.id, displayName: account.name + " (you)" });
  const invitations = personal
    ? await call("/admin/invitations")
    : { data: [] };
  const staff = new Map(invitations.data.map((row) => [row.id, row]));
  const eligible = invitations.data.filter((p) =>
    ["missing", "expired"].includes(p.state),
  );
  const sheet = h("div", "printCards");
  function importRoster() {
    const url = "/admin/imports/oneroster";
    const format = h("select", {}, new Option("Student list", "list"), new Option("OneRoster CSV", "sis"));
    const school = h("input", { maxLength: 128 });
    const files = {};
    const picker = (name) => {
      const file = files[name] = h("input", { type: "file", accept: ".csv,text/csv" });
      return h("label", "field", name + ".csv", file);
    };
    const simple = h("div", "stack", h("p", "", "Use columns name, class and optional id. Use IDs for students who share a name or attend several classes."), picker("list"));
    const sis = h("div", "stack", h("label", "field", "School source ID", school),
      ...["users", "roles", "classes", "enrollments"].map(picker));
    const source = h("div", "stack", h("label", "field", "Format", format), simple, sis);
    const preview = h("div", "stack");
    let apply;
    const confirm = showDialog("Import roster", h("div", "stack", source, preview), "Apply import", async () => {
      if (!apply) throw Error("Preview the current files first.");
      await call(url, "POST", apply());
      await refresh("Roster imported.");
    });
    source.onchange = () => {
      simple.hidden = format.value !== "list";
      sis.hidden = !simple.hidden;
      confirm.disabled = true;
      apply = null;
      preview.replaceChildren();
    };
    source.onchange();
    source.append(button("Preview", guarded(async () => {
      const payload = {};
      if (format.value === "sis") payload.schoolSourcedId = school.value.trim();
      for (const [name, input] of Object.entries(files)) {
        if ((name === "list") !== (format.value === "list")) continue;
        if (!input.files.length) throw Error("Choose " + name + ".csv.");
        payload[name + "Csv"] = await input.files[0].text();
      }
      const view = await call(url, "POST", payload);
      preview.replaceChildren(
        h("p", "", "Adding " + view.newPeople + " people, " + view.newClasses + " classes and " + view.newMemberships + " memberships before any matches."),
        ...view.skipped.map(message => h("p", "", "Skipped " + message)),
      );
      const decisions = view.review.map(row => {
        const options = h("select", {required:true}, new Option("Choose…", ""), new Option("Create new", "create"),
          ...row.candidates.filter(c => c.canLink).map(c => new Option("Link " + c.label + " (" + c.id + ")", c.id)));
        preview.append(h("label", "field", row.label + " · " + row.role + " · " + row.sourceId, options));
        return () => {
          if (!options.value) throw Error("Resolve all matches.");
          return { kind:row.kind, sourceId:row.sourceId, ...(options.value === "create" ? {action:"create"} : {action:"link", existingId:options.value}) };
        };
      });
      const changes = view.changes.map(change => {
        if (change.id.startsWith("move/")) {
          const choice = h("select", "", new Option("Decide later", ""),
            new Option("Withdraw", "accept"), new Option("Keep enrolled", "keep"));
          preview.append(h("label", "field", change.message, choice));
          return {id:change.id, decision:() => choice.value};
        }
        const box = h("input", {type:"checkbox"});
        preview.append(h("label", "who", box, change.message));
        return {id:change.id, decision:() => box.checked ? "accept" : ""};
      });
      const selected = value => changes.filter(c => c.decision() === value).map(c => c.id);
      apply = () => ({...payload, apply:true, previewId:view.previewId,
        decisions:decisions.map(read => read()), acceptedChanges:selected("accept"), declinedMoves:selected("keep")});
      confirm.disabled = false;
    }), "btn secondary"));
  }
  function importTeachers() {
    const names = h("textarea", { rows: 8 });
    const ids = [];
    showDialog(
      "Import teachers",
      h("label", "field", "New teachers only, one name per line", names),
      "Import",
      async () => {
        const rows = names.value
          .split(/\r?\n/)
          .map((name) => name.trim())
          .filter(Boolean);
        if (!rows.length || rows.some((name) => name.length > 180))
          throw Error("Enter one name per line, up to 180 characters.");
        for (const [i, displayName] of rows.entries()) {
          ids[i] ??= crypto.randomUUID();
          await call("/admin/people", "POST", {
            role: "teacher",
            displayName,
            externalId: ids[i],
          });
        }
        await refresh("Teachers added. Choose Invite to set up their logins.");
      },
    );
  }
  function accessPanel() {
    const path = "/admin/administrators";
    const rows = h("div", "stack");
    const invite = () => {
      const name = h("input", {required:true, maxLength:120});
      const username = h("input", {required:true, autocomplete:"off"});
      showDialog("Invite administrator", h("div", "stack",
        h("p", "", "This person will have school-wide access, including student records."),
        h("label", "field", "Full name", name), h("label", "field", "Username", username)),
        "Create invitation", async () => {
          const result = await call(path, "POST", {displayName:name.value.trim(),username:username.value.trim().toLowerCase()});
          showInvitations([result]);
          await load();
        });
    };
    const load = async () => {
      const {data} = await call(path);
      rows.replaceChildren(...data.map(person => h("div", "between",
        h("span", "", person.displayName, " · ", person.self ? "You" : person.state),
        !person.self && button("Remove", () => showDialog("Remove administrator?",
          h("p", "", person.displayName + " will lose school access, including teaching access and connected agents."),
          "Remove access", async () => {
            await call(path + "/" + person.id, "DELETE");
            await refresh("Administrator removed.");
          }, true), "plain"))));
    };
    const panel = h("details","panel padded", h("summary","","Administrators"), rows,
      button("Invite administrator", invite, "btn secondary small"));
    panel.ontoggle = guarded(async () => { if (panel.open) await load(); });
    return panel;
  }
  function archive(group, archived) {
    const action = archived ? "Archive" : "Reopen";
    showDialog(action + " " + group.title + "?",
      h("p", "", archived ? "This removes the class from everyday lists and stops student access. The roster and work stay available in Archived classes." :
        "Current members will be able to use the class again. Assignment dates are unchanged."),
      action, async () => {
        await call("/admin/classes/" + group.id + "/archive", "PUT", { archived });
        await refresh();
      });
  }
  const history = personal ? (await call("/admin/archived-classes")).data : [];
  function mathPanel() {
    const body = h("div", "stack padded");
    const panel = h("details", "panel", h("summary", "padded", "Math standards"), body);
    panel.ontoggle = guarded(async () => {
      if (!panel.open || body.childElementCount) return;
      const path = "/admin/math-standards";
      const { data, selected, release } = await call(path);
      const state = h("select", {}, new Option("Choose a state", ""),
        data.map(row => new Option(row.name, row.state)));
      state.value = selected || "";
      const info = h("p", "small muted");
      const status = h("p", { role: "status" });
      const save = button("Install standards", guarded(async () => {
        save.disabled = true;
        try {
          const receipt = await call(path, "PUT", {state:state.value});
          status.textContent = receipt.count + " math standards installed for " +
            data.find(d => d.state === receipt.state).name + ".";
        } finally { save.disabled = !state.value; }
      }), "btn small");
      state.onchange = () => {
        const row = data.find(d => d.state === state.value);
        info.textContent = row ? row.title + " · " + row.count + " standards. " + row.attribution : "";
        status.textContent = "";
        save.disabled = !row;
      };
      state.onchange();
      body.append(h("p", "", "Learning Commons " + release +
        ". Changing states keeps previous standards and results."),
        h("label", "field", "State for mathematics", state), info, save, status);
    });
    return panel;
  }
  async function results(group) {
    const path = "/classes/" + group.id + "/assignments";
    const tasks = await all(call, path);
    const list = h("div", "stack");
    showDialog(group.title + " · Results", h("div","stack",
      h("p","muted","Read only. Each view is recorded."), list), "Done", async () => {});
    if (!tasks.length) list.append(h("p","","No assignments yet."));
    for (const task of tasks) {
      const records = h("div","stack");
      list.append(button(task.title,guarded(async () => {
        const grid = await call(path + "/" + task.id + "/grid");
        records.replaceChildren(...grid.rows.map(row => h("div","reviewLine",h("b","",row.name + (row.withdrawn ? " · left class" : "")),
          h("p","",grid.itemIds.map((id,i) => {
            const cell = row.answers[id];
            return "Q" + (i+1) + " " + (!cell ? "—" : cell.correct == null ? "Pending" :
              cell.maxPoints > 1 ? cell.points + "/" + cell.maxPoints : cell.correct ? "Correct" : "Incorrect");
          }).join(" · ")))));
      }), "btn secondary"),records);
    }
  }
  function showInvitations(data) {
      sheet.replaceChildren(
        h(
          "div",
          "actions",
          button("Print invitations", () => window.print(), "btn"),
          button(
            "Hide invitations",
            guarded(async () => {
              sheet.replaceChildren();
              await refresh();
            }),
            "btn secondary",
          ),
        ),
        ...data.map((p) =>
          h(
            "article",
            "panel padded inviteSlip",
            h("h3", "", p.displayName),
            h("p", "", location.origin + " · Activate a staff account"),
            h(
              "p",
              "",
              "School code ",
              h("strong", "", p.schoolCode),
              " · Username ",
              h("strong", "", p.username),
            ),
            h("p", "", "Activation code ", h("code", "", p.activationCode)),
            h(
              "p",
              "small muted",
              "Shown once. Activate by " +
                new Date(p.expiresAt).toLocaleString(),
            ),
          ),
        ),
      );
      sheet.scrollIntoView({ block: "start" });
  }
  function invite(rows) {
    const replace = rows.some((p) => ["active", "invited"].includes(p.state));
    const issue = async () => {
      const result = await call("/admin/invitations", "POST", {
        personIds: rows.map((p) => p.id),
        replace,
      });
      showInvitations(result.data);
    };
    if (replace)
      showDialog(
        "Replace this login?",
        h(
          "p",
          "",
          "This will sign " +
            rows[0].displayName +
            " out, disconnect their agents and invalidate their current password or invitation.",
        ),
        "Replace login",
        issue,
        true,
      );
    else return issue();
  }
  function loginState(t) {
    const p = staff.get(t.id);
    if (!p) return null;
    const states = {
      missing: "No login",
      invited: "Invited",
      expired: "Expired",
      active: "Active",
    };
    return [
      pill(states[p.state]),
      button(
        p.state === "missing" ? "Invite" : "Reissue",
        guarded(() => invite([p])),
        "btn secondary small",
      ),
    ];
  }
  const groups = await Promise.all(
    classes.map(async (c) => ({
      ...c,
      staff: (await all(call, "/admin/teachers?classId=" + c.id)).sort(
        nameSort,
      ),
    })),
  );
  async function cardExpiry() {
    const { date } = await call("/admin/card-expiry");
    const picker = h("input", { type: "date", value: date || "" });
    showDialog(
      "Student card expiry",
      h(
        "div",
        "stack",
        h("label", "field", "Last valid day (UTC)", picker),
        h(
          "p",
          "muted",
          "Applies to newly printed cards. Leave blank for one year from printing.",
        ),
      ),
      "Save",
      async () => {
        await call("/admin/card-expiry", "PUT", { date: picker.value || null });
        await refresh("Expiry saved for new student cards.");
      },
    );
  }
  function createClass() {
    const title = h("input", { required: true, maxlength: 120 });
    const subject = h("input", { required: true, maxlength: 120 });
    const teach = h("input", { type: "checkbox" });
    const externalId = crypto.randomUUID();
    showDialog(
      "Create class",
      h(
        "div",
        "",
        h("label", "field", "Class name", title),
        h("label", "field", "Subject", subject),
        h("label", "checkrow", teach, "I teach this class"),
      ),
      "Create class",
      async () => {
        if (!title.value.trim() || !subject.value.trim())
          throw Error("Enter a class name and subject.");
        const group = await call("/admin/classes", "POST", {
          title: title.value.trim(),
          subject: subject.value.trim(),
          externalId,
        });
        if (teach.checked)
          await call(
            "/admin/classes/" + group.id + "/teachers/" + account.id,
            "PUT",
          );
        await refresh(
          teach.checked
            ? "Class created. Choose Teach to assign work."
            : "Class created.",
        );
      },
    );
  }
  function addStudents(group) {
    const input = h("textarea", { rows: 10, required: true });
    const note = h(
      "p",
      "muted",
      "One name per line. Each line creates a new student, even when names match.",
    );
    showDialog(
      "Add students to " + group.title,
      h("div", "stack", note, h("label", "field", "Student names", input)),
      "Add students",
      async () => {
        const names = input.value
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (
          !names.length ||
          names.length > 250 ||
          names.some((n) => n.length > 120)
        )
          throw Error("Enter 1 to 250 names, each up to 120 characters.");
        const result = await call(
          "/admin/classes/" + group.id + "/students",
          "POST",
          { names },
        );
        await refresh(
          many(result.count, "student") +
            " added. Choose Teach to open your class.",
        );
      },
    );
  }
  function edit(group) {
    const original = new Set(group.staff.map((p) => p.id));
    const boxes = teachers.map((p) =>
      h("input", {
        type: "checkbox",
        value: p.id,
        checked: original.has(p.id),
      }),
    );
    const changes = () =>
      boxes.filter((b) => b.checked !== original.has(b.value));
    const warning = h("p", "hint");
    const update = () => {
      ok.disabled = changes().length === 0;
      warning.textContent = boxes.some((b) => b.checked)
        ? ""
        : "No teacher will have access until you add one.";
    };
    const content = h(
      "div",
      "",
      h(
        "p",
        "muted",
        "Selected teachers and their approved agents can see students’ work and manage assignments in this class.",
      ),
      teachers.map((p, i) =>
        h("label", "checkrow", boxes[i], avatar(p.displayName), p.displayName),
      ),
      warning,
    );
    const ok = showDialog(
      "Teachers for " + group.title,
      content,
      "Save changes",
      async () => {
        const diffs = changes();
        for (const box of diffs) {
          await call(
            "/admin/classes/" + group.id + "/teachers/" + box.value,
            box.checked ? "PUT" : "DELETE",
          );
          if (box.checked) original.add(box.value);
          else original.delete(box.value);
        }
        await refresh("Teacher access updated for " + group.title + ".");
      },
    );
    for (const b of boxes) b.onchange = update;
    update();
  }
  return h(
    "div",
    "",
    heading(
      "Class access",
      "Choose the teachers who can view and assign work in each class.",
    ),
    personal && accessPanel(),
    personal && mathPanel(),
    personal && recordPanel(call, [...classes, ...history], account.recordRequest, refresh),
    history.length > 0 && h("details", "panel padded",
      h("summary", "", "Archived classes (" + history.length + ")"),
      history.map(group => h("div", "adminRow",
        h("strong", "", group.title),
        h("span", "muted", new Date(group.archivedAt).toLocaleDateString()),
        h("div", "actions",
          button("Results", guarded(() => results(group)), "plain"),
          button("Reopen", () => archive(group, false), "btn secondary small"))))),
    journal && activityPanel(call),
    h(
      "section",
      "panel",
      h(
        "div",
        "band",
        h("h2", "", "Classes"),
        pill(classes.length),
        personal && button("Card expiry", guarded(cardExpiry), "plain"),
        personal && button("Create class", createClass, "btn small"),
      ),
      groups.map((c) =>
        h(
          "div",
          "adminRow",
          h(
            "div",
            "who",
            h("span", "tile mint", icon("book", 21)),
            h(
              "div",
              "",
              h("strong", "", c.title),
              h("p", "small muted", many(c.learnerCount, "student")),
            ),
          ),
          h(
            "div",
            "chips",
            c.staff.length
              ? c.staff.map((t) =>
                  h("span", "who slim", avatar(t.displayName), t.displayName),
                )
              : pill("No teachers", "amber"),
          ),
          h(
            "div",
            "actions",
            personal && button("Results",guarded(() => results(c)), "plain"),
            personal && button("Archive", () => archive(c, true), "plain"),
            personal &&
              button(
                "Add students",
                () => addStudents(c),
                "btn secondary small",
              ),
            button(
              "Manage teachers",
              () => edit(c),
              "btn secondary small",
              "edit",
            ),
          ),
        ),
      ),
    ),
    h(
      "section",
      "panel directory",
      h(
        "div",
        "band",
        h("h2", "", "Teachers"),
        pill(teachers.length),
        personal && button("Import roster", importRoster, "btn secondary small"),
        personal &&
          button("Import teachers", importTeachers, "btn secondary small"),
      ),
      personal &&
        h(
          "div",
          "padded",
          invitations.pending &&
            h(
              "p",
              "",
              "Your agent requested invitations. Open them here when you are ready to print.",
            ),
          eligible.length > 0 &&
            button(
              invitations.pending
                ? "Open requested invitations"
                : "Invite all without a login",
              guarded(() => invite(eligible)),
              "btn small",
            ),
          sheet,
        ),
      teachers.map((t) => {
        const assigned = groups.filter((c) =>
          c.staff.some((p) => p.id === t.id),
        );
        return h(
          "div",
          "directoryRow",
          h("div", "who", avatar(t.displayName), t.displayName),
          h(
            "div",
            "chips",
            assigned.length
              ? assigned.map((c) => pill(c.title))
              : pill("No classes"),
            loginState(t),
          ),
        );
      }),
      !teachers.length && empty("No teachers yet"),
    ),
  );
}

function activityPanel(call) {
  const list = h("div", "eventList");
  const status = h("span", { role: "status", className: "muted small" });
  let selected = "users",
    version = 0;
  const when = (time) =>
    new Date(time).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "medium",
    });
  const older = button(
    "Older events",
    () => load(older.dataset.cursor),
    "plain",
  );
  const tabs = ["users", "agents"].map((kind) =>
    button(
      kind === "users" ? "User events" : "Agent actions",
      () => {
        selected = kind;
        load();
      },
      "plain",
    ),
  );
  const reload = button("Refresh", () => load(), "plain", "refresh");
  function row(event) {
    const info = [
      event.clientAt && "Browser time · " + when(event.clientAt),
      "Recorded · " + new Date(event.occurredAt).toISOString(),
      "Account · " + event.personId,
      event.classId && "Class · " + event.classId,
      event.assignmentId && "Assignment · " + event.assignmentId,
      event.itemId && "Question · " + event.itemId,
      event.resourceId &&
        ![event.assignmentId, event.itemId].includes(event.resourceId) &&
        "Resource · " + event.resourceId,
      "Request · " + event.requestId,
    ].filter(Boolean);
    const signal = {
      hidden: "Quiz tab hidden",
      returned: "Quiz tab visible again",
      paste_blocked: "Paste blocked",
      fullscreen_exit: "Exited full screen",
    };
    const label =
      signal[event.signalKind] ||
      event.action.replace(/^ui\./, "").replaceAll("_", " ");
    return h(
      "details",
      "eventRow",
      h(
        "summary",
        "",
        h(
          "span",
          "",
          h("strong", "", label[0].toUpperCase() + label.slice(1)),
          h(
            "span",
            "small muted",
            (event.agentName ? event.agentName + " · " : "") +
              event.role +
              " · " +
              event.personId.slice(0, 8),
          ),
        ),
        h(
          "span",
          "small",
          when(event.clientAt || event.occurredAt),
          h(
            "span",
            "muted",
            event.source === "browser"
              ? "Browser"
              : "Server · " + event.outcome,
          ),
        ),
      ),
      h(
        "div",
        "small muted",
        info.map((text) => h("p", "", text)),
      ),
    );
  }
  async function load(cursor = "") {
    const request = ++version;
    tabs.forEach((tab, i) =>
      tab.setAttribute(
        "aria-pressed",
        String(i === (selected === "users" ? 0 : 1)),
      ),
    );
    if (!cursor) list.replaceChildren();
    status.textContent = "Loading…";
    older.hidden = true;
    try {
      const page = await call(
        "/admin/events/" +
          selected +
          "?limit=30" +
          (cursor ? "&before=" + encodeURIComponent(cursor) : ""),
      );
      if (request !== version) return;
      list.append(...page.data.map(row));
      status.textContent = list.childElementCount
        ? "Times shown on this device"
        : "No events recorded yet.";
      older.dataset.cursor = page.nextCursor || "";
      older.hidden = !page.nextCursor;
    } catch {
      if (request === version)
        status.textContent = "Couldn’t load activity. Please refresh.";
    }
  }
  const panel = h(
    "details",
    "panel eventPanel",
    h("summary", "band", h("h2", "", "Activity log")),
    h("div", "between", h("div", "sectionTabs", tabs)),
    h("div", "between", status, reload),
    list,
    older,
  );
  panel.ontoggle = () => {
    if (panel.open) load();
  };
  return panel;
}

// Generate an inert, local, printable document. Treat every database value,
// including submitted writing, as text and never place names in the filename.
function downloadRecords(data, json) {
  let file;
  if (json)
    file = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
  else {
    const doc = document.implementation.createHTMLDocument(
      "Open Quiz student records",
    );
    doc.documentElement.lang = "en";
    const encoding = h("meta");
    encoding.setAttribute("charset", "utf-8");
    doc.head.prepend(
      encoding,
      h("meta", {
        httpEquiv: "Content-Security-Policy",
        content: "default-src 'none'; style-src 'unsafe-inline'",
      }),
      h("meta", {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      }),
    );
    doc.head.append(
      h(
        "style",
        "",
        "body{max-width:46em;margin:auto;padding:1em;font:18px/1.5 system-ui;overflow-wrap:anywhere}dt{font-weight:bold}dd{margin:0 0 .45em;white-space:pre-wrap}dl{border-top:1px solid;padding:1em 0}nav a{display:inline-block;margin-right:1em}",
      ),
    );
    const nav = h("nav");
    doc.body.append(
      h("h1", "", "Open Quiz student records"),
      h("p", "", data.student.display_name, " · ", data.exportedAt),
      nav,
    );
    for (const [key, value] of Object.entries(data)) {
      if (key === "exportedAt") continue;
      const title = key[0].toUpperCase() + key.slice(1);
      const rows = Array.isArray(value) ? value : [value];
      nav.append(h("a", { href: "#" + key }, title));
      doc.body.append(h("h2", { id: key }, title + " (" + rows.length + ")"));
      for (const row of rows) {
        doc.body.append(
          h(
            "dl",
            "",
            Object.entries(row).map(([field, v]) => [
              h("dt", "", field.replaceAll("_", " ")),
              h(
                "dd",
                "",
                v === null
                  ? "—"
                  : typeof v === "object"
                    ? JSON.stringify(v)
                    : String(v),
              ),
            ]),
          ),
        );
      }
    }
    file = new Blob(["<!doctype html>", doc.documentElement.outerHTML], {
      type: "text/html;charset=utf-8",
    });
  }
  const url = URL.createObjectURL(file);
  h("a", {
    href: url,
    download: "open-quiz-records." + (json ? "json" : "html"),
  }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function recordPanel(call, classes, request, refresh) {
  const pane = h("div", "stack padded");
  const title = h("summary", "band", "Student records");
  const section = h("details", "panel", title, pane);
  const match =
    /^(export_student|delete_student|delete_class_work)\/([a-f0-9-]{36})$/i.exec(
      request || "",
    );
  async function review(action, targetId) {
    if (!targetId) throw Error("Select the student or class first.");
    const job = await call("/admin/records/prepare", "POST", {
      action,
      targetId,
    });
    const exporting = action === "export_student",
      group = action === "delete_class_work";
    const input = h("input", { autocomplete: "off", spellcheck: false });
    const format = h(
      "select",
      {},
      new Option("Readable document (HTML)", "html"),
      new Option("Data file (JSON)", "json"),
    );
    const submit = showDialog(
      exporting
        ? "Export student records"
        : group
          ? "Delete all class work"
          : "Delete student records",
      h(
        "div",
        "stack",
        h("strong", "", job.label),
        h(
          "p",
          "small",
          job.external_id && "School ID " + job.external_id + " · ",
          targetId,
        ),
        h(
          "p",
          "",
          group && many(job.students, "student") + " · ",
          many(job.assignments, "assignment"),
          " · ",
          many(job.responses, "response"),
        ),
        exporting
          ? [
              h(
                "p",
                "",
                "Includes identity, access history, accommodations and submitted work. Store this download privately.",
              ),
              h("label", "field", "File format", format),
            ]
          : [
              h(
                "p",
                "",
                group
                  ? "Permanently removes assignments, drafts, answers, marks, averages and linked activity for this class. The roster, reusable quizzes and work in other classes remain."
                  : "Permanently removes this student, their logins, activity and work in every class. Shared assignments stay, and averages update. " +
                      many(job.removedAssignments, "individual assignment") +
                      " will also be removed.",
              ),
              h(
                "p",
                "",
                "This cannot be undone. The deletion itself is logged without the deleted details. ",
                job.backupDays == null
                  ? "Backups may retain a copy. The operator must confirm when they expire."
                  : "The operator reports backup retention of " +
                      many(job.backupDays, "day") +
                      ".",
              ),
              h("label", "field", "Type DELETE to confirm", input),
            ],
      ),
      exporting ? "Download records" : "Permanently delete",
      async () => {
        if (!exporting && input.value !== "DELETE")
          throw Error("Type DELETE to confirm.");
        const result = await call("/admin/records/" + action, "POST", {
          targetId,
          confirmation: job.confirmation,
          confirm: exporting ? "EXPORT" : "DELETE",
        });
        if (exporting) downloadRecords(result, format.value === "json");
        else
          await refresh(
            group ? "Class work deleted." : "Student records deleted.",
          );
      },
      !exporting,
    );
    if (!exporting) {
      submit.disabled = true;
      input.oninput = () => {
        submit.disabled = input.value !== "DELETE";
      };
    }
  }
  async function load() {
    if (!section.open || pane.dataset.loaded) return;
    pane.dataset.loaded = "busy";
    pane.textContent = "Loading records…";
    try {
      const roster = (await all(call, "/admin/people?role=student")).sort(
        nameSort,
      );
      const student = h(
        "select",
        { "aria-label": "Student record" },
        new Option("Select a student", ""),
        roster.map(
          (p) =>
            new Option(
              p.displayName +
                " · " +
                (p.externalId || p.id.slice(0, 8)) +
                (p.active ? "" : " · inactive"),
              p.id,
            ),
        ),
      );
      const group = h(
        "select",
        {},
        new Option("Select a class", ""),
        classes.map((c) => new Option(c.title, c.id)),
      );
      if (match)
        (match[1] === "delete_class_work" ? group : student).value = match[2];
      pane.replaceChildren(
        h(
          "p",
          "",
          "The school decides what to keep. Open Quiz never deletes student records automatically.",
        ),
        ...(match
          ? [
              h(
                "strong",
                "",
                "Requested for review · " + match[1].replaceAll("_", " "),
              ),
            ]
          : []),
        h("label", "field", "Student record", student),
        h(
          "div",
          "actions",
          button(
            "Review export",
            guarded(() => review("export_student", student.value)),
            "btn secondary",
          ),
          button(
            "Review student deletion",
            guarded(() => review("delete_student", student.value)),
            "plain",
          ),
        ),
        h("label", "field", "Class work", group),
        h(
          "div",
          "actions",
          button(
            "Review class deletion",
            guarded(() => review("delete_class_work", group.value)),
            "btn secondary",
          ),
        ),
      );
    } catch (error) {
      delete pane.dataset.loaded;
      pane.textContent = error.message;
    }
  }
  section.ontoggle = load;
  if (match) section.open = true;
  return section;
}
