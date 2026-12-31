import { api } from "./transport.js";
import { h, button, byId } from "./ui.js";

const query = location.search.slice(1);
const request = new URLSearchParams(query);
const destination = new URL(request.get("redirect_uri"));
byId("destination").textContent =
  "Return to " + destination.origin + destination.pathname;
const area = byId("approval"),
  error = byId("error");
const field = (label, control) => h("label", "field", label, control);
const input = (name, options = {}) =>
  h("input", {
    name,
    required: true,
    autocapitalize: "off",
    spellcheck: false,
    ...options,
  });
const submit = (text) =>
  h("button", { type: "submit", className: "btn" }, text);
let account;
const approval = (role) => api(null, role, account?.credentialId || "start");
async function finish(target) {
  if (account) await approval()("/auth/logout", "POST", {}).catch(() => {});
  location.replace(target);
}
function cancel() {
  const url = new URL(destination);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("iss", location.origin);
  if (request.has("state")) url.searchParams.set("state", request.get("state"));
  return finish(url);
}
function show(fields, action) {
  const form = h("form", "stack", fields, button("Cancel", cancel, "plain"));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const trigger = form.querySelector('[type="submit"]');
    if (trigger.disabled) return;
    trigger.disabled = true;
    error.textContent = "";
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (err) {
      error.textContent = err.message;
      trigger.disabled = false;
    }
  };
  area.replaceChildren(form);
}
async function confirm() {
  const roles = h("select", { name: "role" }, new Option("Teacher", "teacher"));
  if (account.role === "admin") {
    roles.add(new Option("Administrator", "admin"));
    const canTeach = await approval("teacher")("/me").then(
      () => true,
      () => false,
    );
    if (!canTeach) roles.remove(0);
  }
  const summary = h("p", "", "");
  const describe = () => {
    summary.textContent =
      roles.value === "admin"
        ? "This assistant can manage school rosters and class access and read activity logs. It cannot issue logins or assign work."
        : "This assistant can read student work, create questions and assign practice and assessments in every class you teach, including classes added later.";
  };
  roles.onchange = describe;
  describe();
  show(
    [
      h("h2", "", "Review access"),
      h("p", "", "Signed in as " + account.displayName),
      field("Grant one role", roles),
      summary,
      field(
        "Hours of access",
        input("hours", { value: 8, type: "number", min: 1, max: 720 }),
      ),
      h(
        "p",
        "small muted",
        "You can revoke access at any time under Agent access.",
      ),
      submit("Approve connection"),
    ],
    async (data) => {
      const approved = await approval(data.role)("/me/mcp-approval", "POST", {
        query,
        validHours: Number(data.hours),
      });
      await finish(approved.redirect);
    },
  );
}
show(
  [
    field("School code", input("schoolCode")),
    field("Username", input("username", { autocomplete: "username" })),
    field(
      "Password",
      input("password", { type: "password", autocomplete: "current-password" }),
    ),
    submit("Sign in"),
  ],
  async (data) => {
    account = await approval()("/auth/login", "POST", data);
    await confirm();
  },
);
