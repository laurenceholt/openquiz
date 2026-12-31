import { devices } from "./phone.js";
import { session, api, reset } from "./transport.js";
import { h, byId, all, icon, avatar, message, showDialog, nameSort } from "./ui.js";
import { adminPage } from "./admin.js";
import { teacherPage } from "./teacher.js";
import { studentPage } from "./student.js";

const roles = { admin: "Admin", teacher: "Teacher", student: "Student" };
const home = { admin: adminPage, teacher: teacherPage, student: studentPage };
const main = byId("main");
const chosen = {},
  lastClass = {};
let activePage;
let info,
  members,
  epoch = 0,
  confirmation;

function go(path, note) {
  confirmation = note ? { path, note } : null;
  if (location.hash === path) render();
  else location.hash = path;
}
function header(account) {
  const role = account.role;
  byId("brand").href = "#" + role;
  byId("roles").replaceChildren(
    ...Object.entries(roles).map(([key, label]) =>
      h("a", { href: "#" + key, "aria-current": role === key ? "page" : "false" }, icon(key, 17), label),
    ),
  );
  if (info.personal) byId("roles").replaceChildren(...info.actions());
  const choices = members.filter((p) => p.role === role);
  const name = h("span", "personName", account.name);
  const select = h(
    "select",
    {
      "aria-label": "Switch " + role + " account",
      onchange: (e) => {
        go("#" + role + "/" + e.target.value);
      },
    },
    choices.map((p) => new Option(p.name, p.id, false, p.id === account.id)),
  );
  byId("identity").replaceChildren(
    h("div", "account", avatar(account.name), name, choices.length > 1 && [icon("down", 15), select]),
  );
}
function chooseStudent(id) {
  chosen.student = id;
}
async function render() {
  activePage?.abort();
  const lifetime = (activePage = new AbortController());
  const run = ++epoch;
  message();
  byId("dialog").close();
  main.setAttribute("aria-busy", "true");
  const note = confirmation?.path === location.hash ? confirmation.note : null;
  confirmation = null;
  const [which, id, classId, page, detail, learnerId] = location.hash.slice(1).split("/");
  const directPicker = !info.personal && !info.paired && location.hash === "#teacher/new";
  const role = info.personal
    ? members[0].role
    : info.paired
      ? "student"
      : Object.hasOwn(home, which)
        ? which
        : "teacher";
  const account =
    members.find((p) => p.role === role && p.id === (directPicker ? chosen[role] : id || chosen[role])) ||
    members.find((p) => p.role === role);
  chosen[role] = account.id;
  header(account);
  const controls = byId("sync");
  if (controls) controls.hidden = directPicker || page === "new" || page === "practice";
  const call = api(account.token, account.role);
  const base = "#" + role + "/" + account.id;
  // A reload after switching roles should keep the selected demo account.
  if (!id && account !== members.find((p) => p.role === role)) history.replaceState(null, "", base);
  const refresh = (note) =>
    render().then((ok) => {
      if (ok && note) message(note);
    });
  try {
    const classes = (await all(call, "/classes")).sort(nameSort);
    const section = classes.find((c) => c.id === (classId || lastClass[account.id])) || classes[0];
    if (section) lastClass[account.id] = section.id;
    const ctx = {
      signal: lifetime.signal,
      delivery: !!(info.hosted || info.followUp),
      personal: !!info.personal,
      journal: !!info.journal,
      card: (p) => info.card(section.id, p),
      classCards: info.classCards,
      account,
      hosted: info.hosted,
      catalog: info.catalog || info.hosted,
      followUp: info.hosted || info.followUp,
      members,
      base,
      call,
      classes,
      section,
      chooseStudent,
      go,
      refresh,
      path: base + "/" + section?.id,
      root: "/classes/" + section?.id,
      page: directPicker ? "new" : classId === section?.id ? page : null,
      detail,
      learnerId,
    };
    const view = await home[role](ctx);
    if (run !== epoch) return;
    main.replaceChildren(view);
    info.journal?.view();
    if (note) message(note);
    document.title = (main.querySelector("h1")?.textContent || roles[role]) + " · Open Quiz";
    return true;
  } catch (error) {
    if (run !== epoch) return;
    main.replaceChildren(
      h(
        "section",
        "panel padded",
        h("h2", "", "Couldn’t open this page"),
        h("p", "muted", error.message),
        h("a", { className: "btn", href: base }, "Go back"),
      ),
    );
  } finally {
    if (run === epoch) {
      main.setAttribute("aria-busy", "false");
      main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }
}
async function start() {
  info = await session();
  if (!info.personal)
    devices(info, (note) =>
      render().then((ok) => {
        if (ok) message(note);
      }),
    );
  if (info.expired) return;
  members = info.accounts;
  byId("school").textContent = info.school === "Open Quiz" ? "" : info.school;
  if (reset && !info.paired)
    byId("reset").onclick = () =>
      showDialog(
        "Reset the demo school?",
        h(
          "p",
          "muted",
          info.hosted
            ? "Start a new demo school? You’ll lose access to this school and all linked student phones will disconnect."
            : "This restores the sample classes, assignments and scores in this browser. Your changes to the fictional school will be cleared.",
        ),
        "Reset school",
        reset,
        true,
      );
  window.addEventListener("hashchange", () =>
    location.hash.startsWith("#join/") ? location.reload() : render(),
  );
  await render();
  if (info.error) message(info.error, true);
}
start().catch((e) => {
  main.setAttribute("aria-busy", "false");
  main.replaceChildren(
    h(
      "div",
      "narrow panel padded",
      h("h2", "", "Couldn’t open your school"),
      h("p", "muted", e.message),
      h("button", { className: "btn secondary", onclick: () => location.reload() }, "Try again"),
    ),
  );
});
