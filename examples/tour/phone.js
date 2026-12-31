import { h, byId, button, showDialog, guarded, message } from "./ui.js";

function enter(info) {
  const input = h("input", {
    type: "text",
    maxLength: 16,
    placeholder: "XXXXX XXXXX",
    autocapitalize: "characters",
    autocomplete: "off",
    spellcheck: false,
  });
  const submit = showDialog(
    "Join as a student",
    h(
      "div",
      "",
      h("p", "muted", "Enter the one-time code shown on the teacher’s screen under Open on phone."),
      h("label", "field", "Student code", input),
    ),
    "Connect",
    async () => {
      await info.join(input.value);
    },
  );
  input.oninput = () => {
    submit.disabled = input.value.replace(/[\s-]/g, "").length !== 10;
  };
  input.oninput();
  input.onkeydown = (e) => {
    if (e.key === "Enter") submit.click();
  };
  input.focus();
}
export function devices(info, refresh) {
  if (!info.hosted) return;
  const row = h("div", { id: "sync", className: "syncRow" });
  if (info.paired || info.expired) {
    byId("roles").hidden = true;
    byId("reset").hidden = true;
    document.querySelector("header").classList.add("studentOnly");
    row.append(
      button(
        "Disconnect",
        () =>
          showDialog(
            "Disconnect this device?",
            h("p", "muted", "Submitted answers stay saved. You’ll need another student code to reconnect."),
            "Disconnect",
            info.leave,
            true,
          ),
        "plain small",
      ),
    );
  }
  row.append(button("Enter code", () => enter(info), "plain small", "phone"));
  if (!info.expired)
    row.append(
      button(
        "Refresh",
        guarded(() => refresh("Up to date.")),
        "plain small",
        "refresh",
      ),
    );
  byId("main").before(h("div", "shell", row));
  if (info.expired) {
    byId("main").setAttribute("aria-busy", "false");
    byId("main").replaceChildren(
      h(
        "div",
        "narrow panel padded",
        h("h1", "", "Student connection ended"),
        h("p", "muted", "Ask for a new code or disconnect to open your own demo school."),
      ),
    );
  }
}

// The short code and QR are two representations of the same single-use ticket.
// Student devices receive no owner credentials, teacher profiles or answer keys.
export function phoneButton(ctx, people, assignmentId) {
  if (!ctx.hosted || !people.length) return null;
  return button(
    "Open on phone",
    () => {
      const dlg = byId("dialog");
      const close = button("", () => dlg.close(), "plain", "close");
      close.setAttribute("aria-label", "Close");
      const output = h("div", { className: "phoneOutput", "aria-live": "polite" });
      const choices = h(
        "select",
        { "aria-label": "Student for this phone" },
        people.map((p) => new Option(p.displayName, p.id)),
      );
      const alert = h("div", { className: "error", role: "alert" });
      const getCode = async () => {
        const learnerId = choices.value;
        choices.disabled = true;
        alert.textContent = "";
        output.replaceChildren(h("p", "muted", "Preparing a one-time code…"));
        try {
          const { code, qr, connected } = await ctx.call(ctx.root + "/phone", "POST", {
            learnerId,
            assignmentId,
          });
          const name = choices.selectedOptions[0].text;
          const revoke = button(
            "Disconnect phone",
            guarded(async () => {
              await ctx.call(ctx.root + "/phone/" + learnerId, "DELETE");
              dlg.close();
              message("Disconnected " + name + " and cancelled the code.");
            }),
            "plain small",
          );
          const copy = button(
            "Copy link",
            guarded(async () => {
              await navigator.clipboard.writeText(location.origin + "/#join/" + code);
              copy.textContent = "Copied";
            }),
            "plain small",
          );
          output.replaceChildren(
            h(
              "p",
              "muted",
              "Scan with the phone’s camera to open " +
                (assignmentId ? "this assignment" : "assignments") +
                " as " +
                name +
                ".",
            ),
            h("img", { src: qr, alt: "One-time QR code for " + name, width: 208, height: 208 }),
            h("p", "small", "Or tap ", h("strong", "", "Enter code"), " on the other device."),
            h("strong", "joinCode", code.slice(0, 5) + " " + code.slice(5)),
            h("p", "small muted", "Single use · Expires in 15 minutes"),
            h(
              "p",
              "small muted",
              connected
                ? "Connecting again replaces this student’s previous phone."
                : "The phone stays connected as this student for up to 30 days.",
            ),
            h(
              "div",
              "phoneActions",
              copy,
              connected && revoke,
              button("Done", () => dlg.close(), "btn secondary small"),
            ),
          );
        } catch (e) {
          output.replaceChildren(button("Try again", getCode, "btn secondary"));
          alert.textContent = e.message;
        } finally {
          choices.disabled = false;
        }
      };
      choices.onchange = getCode;
      dlg.replaceChildren(
        h("div", "between", h("h2", { id: "dialogTitle" }, "Open on phone"), close),
        ...(people.length > 1 ? [h("label", "field phoneSelect", "Student", choices)] : []),
        output,
        alert,
      );
      dlg.showModal();
      getCode();
    },
    "btn",
    "phone",
  );
}
