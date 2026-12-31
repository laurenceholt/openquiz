// School edition only. The browser sends the HttpOnly session cookie.
// An open tab echoes its public credential ID to prevent account mix-ups.
import { all, apiResult, byId, h, button, guarded, showDialog, message } from "./ui.js";
const pictures = {
  sun: "☀️",
  moon: "🌙",
  star: "⭐",
  cat: "🐱",
  dog: "🐶",
  fish: "🐟",
  apple: "🍎",
  tree: "🌳",
  bus: "🚌",
  ball: "⚽",
  house: "🏠",
  book: "📘",
  flower: "🌷",
  bird: "🐦",
  shoe: "👟",
  key: "🔑",
};
export const reset = null;
let credentialId;
let leaving = false;
function leave() {
  if (leaving) return;
  leaving = true;
  document.title = "Open Quiz";
  document.body.replaceChildren();
  // Force a new document even if the only URL change was a fragment.
  history.replaceState(null, "", "/?signin");
  location.reload();
}

function protectPage(person) {
  credentialId = person.credentialId;
  const tabs = typeof BroadcastChannel === "function" ? new BroadcastChannel("oq-school") : null;
  if (tabs) {
    tabs.onmessage = ({data}) => {
      if (data.signedOut === credentialId || (data.active && data.active !== credentialId)) leave();
    };
    tabs.postMessage({ active: credentialId });
  }
  // A restored document must recheck its authority before showing any work.
  window.addEventListener("pagehide", () => {
    tabs?.close();
    document.documentElement.hidden = true;
    document.title = "Open Quiz";
  });
  window.addEventListener("pageshow", e => {
    if (e.persisted) location.reload();
  });
  return () => {
    tabs?.postMessage({ signedOut: credentialId });
    leave();
  };
}

export function api(token, role, approvalId) {
  return async (path, method = "GET", body, key) => {
    const headers = {};
    if (role === "teacher") headers["X-Open-Quiz-Role"] = "teacher";
    if (token) headers.Authorization = "Bearer " + token;
    else headers["X-Open-Quiz-Browser"] = approvalId ? "approval:" + approvalId : credentialId || "start";
    if (body) headers["Content-Type"] = "application/json";
    if (key) headers["Idempotency-Key"] = key;
    const r = await fetch("/api/v1" + path, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      credentials: token ? "omit" : "same-origin",
      keepalive: path.endsWith("/signals") || path.includes("/drafts/") || path === "/auth/logout",
      cache: "no-store",
    });
    if (r.status === 204) return;
    if (r.status === 401 && !token && credentialId) leave();
    if (r.status === 401 && path === "/auth/session") return {};
    return apiResult(r);
  };
}
const field = (name, el) => h("label", "field", name, el);
const input = (name, props = {}) =>
  h("input", {
    name,
    required: true,
    autocomplete: "off",
    spellcheck: false,
    autocapitalize: "off",
    ...props,
  });
const secret = (name, props = {}) =>
  input(name, { type: "password", ...props });
const send = api();
// A shortcut is an account hint only. Never put the secret or a session in a link.
export function studentShortcut(fragment) {
  const fields = new URLSearchParams(fragment.replace(/^#/, ""));
  const joinCode = (fields.get("join") || "").toUpperCase();
  if (!/^[A-Z2-9]{8}$/.test(joinCode)) return null;
  const target = fields.get("assignment") || "";
  const assignment = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
    target,
  )
    ? target
    : null;
  return {
    joinCode,
    mode: fields.get("mode") === "icons" ? "icons" : "join",
    assignment,
  };
}
export function cardLink(origin, card) {
  const params = new URLSearchParams({ join: card.joinCode });
  if (card.icons) params.set("mode", "icons");
  return origin + "/#" + params;
}
export function destination(shortcut, credentials, session) {
  if (
    !shortcut?.assignment ||
    session.role !== "student" ||
    !session.classId ||
    credentials.joinCode?.toUpperCase() !== shortcut.joinCode
  )
    return null;
  return (
    "#student/" +
    session.personId +
    "/" +
    session.classId +
    "/practice/" +
    shortcut.assignment
  );
}
// Remember only the successful sign-in tab. Staff is the default. Managed
// or private browsers can deny storage without preventing authentication.
const modeKey = "oq-sign-in-mode";
function preferredMode() {
  try {
    const mode = localStorage.getItem(modeKey);
    if (mode === "join" || mode === "icons") return mode;
  } catch { /* Storage unavailable. */ }
  return "login";
}
function rememberMode(mode) {
  try {
    if (mode === "join" || mode === "icons") localStorage.setItem(modeKey, mode);
    else localStorage.removeItem(modeKey);
  } catch { /* The preference is optional. */ }
}
async function signin() {
  const links = new URLSearchParams(location.hash.slice(1));
  const shortcut = studentShortcut(location.hash);
  const query = new URLSearchParams(location.search);
  const launch = new URLSearchParams(location.hash.slice(1)).get("lti");
  const special = launch || shortcut || links.has("invite") || links.has("reset") ||
    query.has("state") || query.has("signin");
  if (!special) {
    const restored = await send("/auth/session");
    if (restored.credentialId) {
      const [role, id] = location.hash.slice(1).split("/");
      if (location.search || (location.hash && (id !== restored.personId ||
          (role !== restored.role && !(role === "teacher" && restored.role === "admin"))))) {
        history.replaceState(null, "", "/");
      }
      return restored;
    }
  }
  if (location.search || location.hash) history.replaceState(null, "", "/");
  if (launch) {
    const login = await send("/lti/redeem", "POST", { code: launch });
    history.replaceState(
      null,
      "",
      "#student/" +
        login.personId +
        "/" +
        login.classId +
        "/practice/" +
        login.assignmentId,
    );
    return login;
  }
  const err = h("p", { role: "alert", className: "error" });
  if (query.has("state") && query.has("code")) {
    try {
      const account = await send("/auth/oidc/finish", "POST", {
        code: query.get("code"),
        state: query.get("state"),
      });
      rememberMode("login");
      return account;
    } catch {
      err.textContent = "School sign-in did not complete. Please try again.";
    }
  }
  const { enabled } = await send("/auth/oidc");
  return new Promise((resolve) => {
    function show(mode) {
      if (["signup", "reset", "forgot"].includes(mode)) {
        const start = mode === "signup",
          forgot = mode === "forgot";
        const title = start
          ? "Set up your school"
          : forgot
            ? "Recover your account"
            : "Choose a new password";
        const label = start
          ? "Create school and class"
          : forgot
            ? "Send recovery email"
            : "Save password";
        const typed = (label, key, options = {}) =>
          field(label, input(key, { maxLength: 120, ...options }));
        const loginField = (label, key) =>
          typed(label, key, {
            maxLength: 64,
            pattern: "[a-zA-Z0-9][a-zA-Z0-9_.@\\-]*",
          });
        const form = h(
          "form",
          "stack",
          start && [
            h(
              "p",
              "muted",
              "This invitation verifies your email. Save the school code and username you choose for signing in.",
            ),
            typed("Your name", "name"),
            typed("School name", "school"),
          ],
          (start || forgot) && [
            loginField("School code", "schoolCode"),
            loginField("Username", "username"),
          ],
          !forgot &&
            field(
              "New password (15 or more characters)",
              secret("password", {
                autocomplete: "new-password",
                minLength: 15,
                maxLength: 256,
              }),
            ),
          start && [typed("First class", "title"), typed("Subject", "subject")],
          err,
          h("button", { type: "submit", className: "btn" }, label),
          button("Back to sign in", () => show("login"), "plain"),
        );
        form.onsubmit = guarded(async () => {
          const values = Object.fromEntries(new FormData(form));
          if (!forgot) values.token = links.get(start ? "invite" : "reset");
          try {
            const result = await send("/auth/" + mode, "POST", values);
            form.reset();
            if (start) {
              form.remove();
              resolve(result);
              return;
            }
            show("login");
            err.textContent = forgot
              ? "If this account has a verified email, look for a reset link. Otherwise contact your administrator."
              : "Password saved. Sign in with the new password.";
          } catch (error) {
            err.textContent = error.message;
          }
        });
        byId("main").setAttribute("aria-busy", "false");
        byId("main").replaceChildren(
          h("section", "login panel padded stack", h("h1", "", title), form),
        );
        return;
      }
      const icons = [];
      const entry = h("div", { className: "iconEntry", "aria-live": "polite" });
      const update = () =>
        (entry.textContent = Array.from(
          { length: 4 },
          (_, i) => pictures[icons[i]] || "○",
        ).join(" "));
      update();
      const code = input("schoolCode");
      const kid = ["join", "icons"].includes(mode),
        activate = mode === "activate";
      const choose = (title, id) =>
        button(
          title,
          () => {
            err.textContent = "";
            show(id);
          },
          mode === id ? "btn" : "btn secondary",
        );
      const submit = h(
        "button",
        { type: "submit", className: "btn" },
        activate
          ? "Activate account"
          : kid
            ? shortcut?.assignment
              ? "Open quiz"
              : "Join class"
            : "Sign in",
      );
      const form = h(
        "form",
        "stack",
        h(
          "div",
          "loginModes",
          choose("Staff", "login"),
          choose("Student PIN", "join"),
          choose("Pictures", "icons"),
        ),
        kid
          ? field(
              "Your join code",
              input("joinCode", {
                value: shortcut?.joinCode || "",
                maxLength: 8,
                minLength: 8,
                autocapitalize: "characters",
                autocorrect: "off",
              }),
            )
          : activate
            ? field("Activation code", secret("activationCode"))
            : [
                field("School code", code),
                field(
                  "Username",
                  input("username", { autocomplete: "username" }),
                ),
              ],
        mode === "icons"
          ? [
              h("p", "", "Choose your four pictures in order."),
              entry,
              h(
                "div",
                "pictures",
                Object.entries(pictures).map(([key, glyph]) =>
                  h(
                    "button",
                    {
                      type: "button",
                      "aria-label": key,
                      onclick: () => {
                        if (icons.length < 4) {
                          icons.push(key);
                          update();
                        }
                      },
                    },
                    glyph,
                  ),
                ),
              ),
              button(
                "Undo",
                () => {
                  icons.pop();
                  update();
                },
                "plain",
              ),
            ]
          : kid
            ? field(
                "Six-digit PIN",
                secret("pin", {
                  inputMode: "numeric",
                  pattern: "[0-9]{6}",
                  maxLength: 6,
                }),
              )
            : field(
                activate ? "New password (15 or more characters)" : "Password",
                secret("password", {
                  minLength: 15,
                  autocomplete: activate ? "new-password" : "current-password",
                }),
              ),
        err,
        submit,
        mode === "login" &&
          enabled &&
          button(
            "Sign in with school SSO",
            guarded(async () => {
              if (!code.reportValidity()) return;
              const start = await send("/auth/oidc/start", "POST", {
                schoolCode: code.value,
              });
              location.assign(start.authorizationUrl);
            }),
            "btn secondary",
          ),
        mode === "login" &&
          button("Activate a staff account", () => show("activate"), "plain"),
        mode === "login" &&
          button("Forgot password?", () => show("forgot"), "plain"),
      );
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        err.textContent = "";
        const body = Object.fromEntries(new FormData(form));
        try {
          if (mode === "icons") {
            if (icons.length !== 4) throw Error("Choose four pictures.");
            body.icons = icons;
          }
          const login = await send(
            "/auth/" + (kid ? "join" : mode),
            "POST",
            body,
          );
          rememberMode(mode);
          const target = destination(shortcut, body, login);
          if (target) history.replaceState(null, "", target);
          resolve(login);
          form.reset();
          form.remove();
        } catch (error) {
          err.textContent = error.message;
          submit.disabled = false;
        }
      };
      byId("main").setAttribute("aria-busy", "false");
      byId("main").replaceChildren(
        h(
          "section",
          "login panel padded stack",
          h(
            "h1",
            "",
            activate
              ? "Activate account"
              : kid
                ? shortcut?.assignment
                  ? "Start your quiz"
                  : "Join your class"
                : "Welcome to Open Quiz",
          ),
          form,
        ),
      );
    }
    show(
      links.has("invite")
        ? "signup"
        : links.has("reset")
          ? "reset"
          : shortcut?.mode || preferredMode(),
    );
  });
}

async function classCards({ call, root, refresh, section }) {
  const path = root + "/cards";
  const status = await call(path);
  const mode = h(
    "select",
    { "aria-label": "Card type" },
    new Option("Six-digit PIN", "pin"),
    new Option("Pictures", "icons"),
  );
  const sheet = h("div", "printCards");
  const label = status.pending
    ? "Open requested cards"
    : "Print cards for this class";
  const generate = async () => {
    const kind = mode.value;
    const result = await call(path, "POST", {
      mode: kind,
      replace: status.existing > 0,
    });
    controls.hidden = true;
    sheet.replaceChildren(
      h(
        "div",
        "actions",
        button("Print cards", () => window.print(), "btn"),
        button(
          "Hide cards",
          guarded(async () => {
            sheet.replaceChildren();
            await refresh();
          }),
          "btn secondary",
        ),
      ),
      h(
        "p",
        "small muted",
        "Shown once. Print now and hand each student only their own card.",
      ),
      h(
        "div",
        "slipGrid",
        result.data.map((card) =>
          h(
            "article",
            "studentSlip panel",
            h("strong", "", card.name),
            h("div", "small", location.origin),
            h("div", "", "Join code ", h("strong", "", card.joinCode)),
            h(
              "div",
              "",
              card.pin ? "PIN " : "Pictures ",
              h(
                "strong",
                "",
                card.pin || card.icons.map((i) => pictures[i]).join(" "),
              ),
            ),
            h(
              "div",
              "small",
              "All your classes · expires " +
                new Date(card.expiresAt).toLocaleDateString(undefined, {
                  timeZone: "UTC",
                }),
            ),
          ),
        ),
      ),
    );
    sheet.scrollIntoView({ block: "start" });
  };
  const controls = h(
    "div",
    "actions",
    status.pending && h("strong", "", "Agent request · " + section.title),
    mode,
    button(
      label,
      guarded(async () => {
        if (status.existing)
          showDialog(
            "Replace existing cards?",
            h(
              "p",
              "",
              status.existing +
                " students already have a working card. This replaces cards for every class and signs those students out of their card sessions.",
            ),
            "Replace and print",
            generate,
            true,
          );
        else await generate();
      }),
      "btn secondary small",
    ),
  );
  return h("section", "cardPrint", controls, sheet);
}
function signInCard(call, section, p) {
  const output = h("div", { role: "status", className: "printCards" });
  const generate = (mode) =>
    button(
      mode === "pin" ? "New PIN" : "New pictures",
      () =>
        showDialog(
          "Issue a new sign-in card?",
          h(
            "p",
            "",
            "This signs " +
              p.displayName +
              " out of card sessions and replaces their card for every class.",
          ),
          "Issue card",
          async () => {
            const card = await call(
              "/classes/" + section + "/learners/" + p.id + "/card",
              "POST",
              {
                mode,
              },
            );
            output.replaceChildren(
              h("strong", "", p.displayName),
              h("p", "small", location.origin),
              h("h3", "", "Join code"),
              h("p", "iconEntry", card.joinCode),
              button(
                "Copy student sign-in link",
                guarded(async () => {
                  await navigator.clipboard.writeText(
                    cardLink(location.origin, card),
                  );
                  message("Link copied. Share the PIN or pictures separately.");
                }),
                "btn secondary",
              ),
              h("h3", "", card.pin ? "PIN" : "Pictures"),
              h(
                "div",
                "iconEntry",
                card.pin || card.icons.map((key) => pictures[key]).join(" "),
              ),
              h(
                "p",
                "small muted",
                "Shown once · expires " +
                  new Date(card.expiresAt).toLocaleDateString(),
              ),
              button("Print card", () => window.print(), "btn secondary"),
              button("Hide", () => output.replaceChildren(), "plain"),
            );
          },
        ),
      "btn secondary",
    );
  return h(
    "section",
    "panel padded stack",
    h("h2", "", "Sign-in card"),
    h("p", "muted", "Give the code and secret privately to this student."),
    h("div", "who", generate("pin"), generate("icons")),
    output,
  );
}
async function agents(call, user) {
  const name = input("agentName", { maxLength: 100 });
  const hours = input("hours", { type: "number", min: 1, max: 720, value: 8 });
  const [grants, identity] = await Promise.all([
    all(call, "/me/agents"),
    call("/me"),
  ]);
  const address = identity.connectorUrl;
  const details = h(
    "div",
    "stack",
    address && [
      h(
        "p",
        "",
        "Paste this address into your assistant’s MCP settings, then sign in and approve the connection.",
      ),
      field(
        "Connector address",
        h("input", {
          value: address,
          readOnly: true,
          onclick: (e) => e.target.select(),
        }),
      ),
      button(
        "Copy address",
        guarded(async () => {
          await navigator.clipboard.writeText(address);
          message("Connector address copied.");
        }),
        "btn secondary",
      ),
    ],
    grants.map((g) =>
      h(
        "div",
        "between",
        g.agentName +
          (g.role ? " (" + g.role + ")" : "") +
          " · " +
          new Date(g.expiresAt).toLocaleString(),
        button(
          "Revoke",
          guarded(async () => {
            await call("/me/agents/" + g.id, "DELETE");
            byId("dialog").close();
            message("Access revoked.");
          }),
          "plain",
        ),
      ),
    ),
    h(
      "p",
      "muted",
      user.role === "admin"
        ? "An admin agent can change school rosters and class access."
        : "A teacher agent can read and change work in all your classes.",
    ),
    h(
      "p",
      "",
      "For a local agent, use the file option below. Save the connection file privately. Anyone with it can use this access until it expires or you revoke it.",
    ),
    field("Agent name", name),
    field("Hours of access", hours),
  );
  showDialog("Agent access", details, "Approve and download", async () => {
    if (!name.reportValidity() || !name.value.trim() || !hours.reportValidity())
      throw Error("Check the name and duration.");
    const grant = await call("/me/agents", "POST", {
      agentName: name.value.trim(),
      validHours: Number(hours.value),
    });
    const url = URL.createObjectURL(
      new Blob(
        [JSON.stringify({ origin: location.origin, token: grant.token })],
        {
          type: "application/json",
        },
      ),
    );
    const a = h("a", { href: url, download: "open-quiz-grant.json" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message("Access approved. Keep the downloaded file private.");
  });
}
export async function session() {
  const recordRequest = new URLSearchParams(location.hash.slice(1)).get("records");
  const requested = new URLSearchParams(location.hash.slice(1)).get("cards");
  const person = await signin();
  const finishLogout = protectPage(person);
  const call = api();
  if (person.role === "admin" && location.hash.startsWith("#teacher/" + person.personId)) {
    try {
      await api(null, "teacher")("/me");
      person.teaching = true;
    } catch {
      history.replaceState(null, "", "/");
    }
  }
  const journal =
    document.documentElement.dataset.journal === "v1"
      ? interactionJournal()
      : null;
  const logout = button(
    "Sign out",
    guarded(async () => {
      await journal?.flush();
      try {
        await call("/auth/logout", "POST", {});
        finishLogout();
      } catch {
        if (!leaving) throw Error("Sign-out did not finish. Reconnect and choose Sign out again.");
      }
    }),
    "btn secondary",
  );
  const account = {
    id: person.personId,
    recordRequest: person.role === "admin" ? recordRequest : null,
    name: person.displayName,
    role: person.teaching ? "teacher" : person.role,
    credentialId,
  };
  if (
    requested &&
    /^[a-f0-9-]{36}$/i.test(requested) &&
    person.role !== "student"
  ) {
    const available = await all(api(null, "teacher"), "/classes").catch(
      () => [],
    );
    if (available.some((c) => c.id === requested)) {
      account.role = "teacher";
      history.replaceState(
        null,
        "",
        "#teacher/" + account.id + "/" + requested,
      );
    }
  }
  const active = () => api(null, account.role);
  const actions = () => [
    ...(person.role === "admin"
      ? [
          button(
            account.role === "teacher" ? "Administration" : "Teach",
            guarded(async () => {
              const next = account.role === "teacher" ? "admin" : "teacher";
              await api(null, next)("/me");
              account.role = next;
              location.hash = "#" + next + "/" + account.id;
            }),
            "plain",
          ),
        ]
      : []),
    ...(person.role === "student"
      ? []
      : [
          button(
            "Agent access",
            guarded(() => agents(active(), account)),
            "plain",
          ),
        ]),
    logout,
  ];
  return {
    personal: true,
    journal,
    school: "Open Quiz",
    catalog: true,
    followUp: true,
    actions,
    card: (section, p) => signInCard(active(), section, p),
    classCards,
    accounts: [account],
  };
}

// An authenticated, short-lived journal of interactions inside Open Quiz.
// Values, keys, clipboard data, URLs and DOM text are never serialized.
// Only a student form can provide question context, verified again by the API.
function interactionJournal() {
  let batch, timer, lastForm, lastResults, lastFeedback;
  const buttons = new Map([
    ["Sign out", "sign_out"],
    ["Start timer", "start_timer"],
    ["Try again", "retry"],
    ["Continue", "continue"],
    ["Keep going", "continue"],
    ["Resume", "resume"],
    ["Agent access", "agent_access"],
    ["Refresh", "refresh"],
    ["Manage teachers", "manage_teachers"],
    ["New assignment", "new_assignment"],
  ]);
  function flush() {
    clearTimeout(timer);
    if (leaving || !batch) return;
    const body = JSON.stringify(batch);
    batch = undefined;
    // Best effort, including when iOS suspends a tab. No retry loop.
    return fetch("/api/v1/me/events", {
      method: "POST",
      body,
      keepalive: true,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        "X-Open-Quiz-Browser": credentialId,
        "Content-Type": "application/json",
      },
    }).catch(() => {});
  }
  function note(action, urgent = false, id = crypto.randomUUID()) {
    const form = document.querySelector("main form.player");
    const { classId, assignmentId, itemId } = form?.dataset || {};
    if (
      batch &&
      (batch.itemId !== itemId || batch.assignmentId !== assignmentId)
    )
      flush();
    if (!batch) {
      batch = { classId, assignmentId, itemId, events: [] };
      timer = setTimeout(flush, 1200);
    }
    batch.events.push({
      id,
      action,
      at: new Date().toISOString(),
    });
    if (urgent || batch.events.length >= 40) flush();
  }
  const main = byId("main");
  function changed() {
    const form = main.querySelector("form.player");
    const results = main.querySelector(".gradeBanner");
    const feedback = main.querySelector(
      ".oq-celebration,.player .playActions strong[role=status]",
    );
    if (form && form !== lastForm) note("question_view");
    if (results && results !== lastResults) note("results_view");
    if (feedback && feedback !== lastFeedback)
      note(
        feedback.matches(".oq-celebration") ? "celebration" : "feedback_view",
      );
    lastForm = form;
    lastResults = results;
    lastFeedback = feedback;
  }
  new MutationObserver(changed).observe(main, {
    childList: true,
    subtree: true,
  });
  new MutationObserver(() =>
    note(byId("dialog").open ? "dialog_open" : "dialog_close"),
  ).observe(byId("dialog"), { attributes: true, attributeFilter: ["open"] });
  document.addEventListener(
    "click",
    (e) => {
      const el = e.target.closest("button,a,[role=button]");
      if (!el) return;
      if (el.matches(".mathKey")) return note("math_key");
      if (el.matches(".diagramScale"))
        return note(
          el.getAttribute("aria-pressed") === "true"
            ? "diagram_fit"
            : "diagram_enlarge",
        );
      if (el.matches("a"))
        return note(
          el.matches(".practiceCard")
            ? "open_assignment"
            : el.closest(".quizStage")
              ? "exit_assignment"
              : el.matches(".course")
                ? "class_switch"
                : el.matches(".rosterRow")
                  ? "open_student"
                  : "link",
        );
      if (el.type !== "submit")
        note(buttons.get(el.textContent.trim()) || "button");
    },
    true,
  );
  // Record the first non-empty edit, never individual keys or input content.
  const started = new WeakSet();
  document.addEventListener(
    "input",
    (event) => {
      const input = event.target;
      if (
        !input.matches('form.player input[name="number"]') ||
        !input.value.trim() ||
        document.hidden ||
        started.has(input) ||
        input.closest("fieldset:disabled")
      )
        return;
      started.add(input);
      note("answer_started");
    },
    true,
  );
  document.addEventListener("oq:sending", (event) => {
    if (event.target.matches("form.player"))
      note("answer_sent", true, event.detail);
  });
  document.addEventListener(
    "submit",
    (e) => note(e.target.matches(".player") ? "answer_submit" : "form_submit"),
    true,
  );
  document.addEventListener(
    "invalid",
    (e) => {
      if (e.target.closest(".player")) note("answer_invalid");
    },
    true,
  );
  document.addEventListener(
    "change",
    (e) => {
      if (e.target.closest(".player")) {
        if (e.target.matches("input[type=radio],input[type=checkbox]"))
          note(e.target.checked ? "answer_selected" : "answer_deselected");
        else note("answer_edited");
      } else if (!e.target.matches("input[type=password]"))
        note("field_change");
    },
    true,
  );
  document.addEventListener(
    "toggle",
    (e) => {
      if (e.target.matches("details"))
        note(e.target.open ? "details_open" : "details_close");
    },
    true,
  );
  document.addEventListener("visibilitychange", () => {
    const input = main.querySelector('form.player input[name="number"]');
    if (input) started.delete(input);
    note(document.hidden ? "tab_hidden" : "tab_returned", document.hidden);
  });
  window.addEventListener("pagehide", () => note("page_leave", true));
  return { flush, view: () => note("page_view") };
}
