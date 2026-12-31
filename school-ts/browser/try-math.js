import { h, button, math, byId } from "./ui.js";
import { questionView } from "./student.js";
import { enhance } from "./editor.js";

const modes = [
  [
    "Fractions",
    "Try entering a mixed number.",
    { unit: "", forms: ["integer", "decimal", "mixed", "fraction"] },
  ],
  [
    "Equations",
    "Try entering an equation with x.",
    { input: "algebra", mode: "equation", variables: ["x"] },
  ],
  [
    "Numbers",
    "Try entering a negative decimal.",
    { unit: "", forms: ["integer", "decimal"] },
  ],
];
const main = byId("main");
main.setAttribute("aria-busy", "false");
const area = h("section", "panel player keypadDemo");
const tabs = modes.map(([label], i) => button(label, () => show(i), "plain"));
main.replaceChildren(
  h(
    "div",
    "narrow",
    h("h1", "", "Math keypad"),
    h("p", "muted", "Try the student editor. Nothing here is saved or graded."),
    h("div", "sectionTabs demoModes", tabs),
    area,
  ),
);
function show(index) {
  const [, stem, config] = modes[index];
  tabs.forEach((tab, i) =>
    tab.setAttribute("aria-pressed", String(i === index)),
  );
  const result = h("div", { role: "status", className: "entryResult" });
  const form = h(
    "form",
    "",
    questionView({ stem, itemType: "ShortAnswer", config }),
    h("div", { className: "error", role: "alert" }),
    h(
      "div",
      "playActions",
      button("Clear", () => show(index), "plain"),
      h("button", { type: "submit", className: "btn" }, "Preview answer"),
    ),
    result,
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    const value = new FormData(form).get("number");
    result.replaceChildren(
      h("span", "small muted", "Answer preview"),
      h(
        "div",
        "richLabel",
        math(value).map((piece) =>
          typeof piece === "string"
            ? piece
                .split(/(\^\d+)/)
                .map((part) =>
                  part.startsWith("^") ? h("sup", "", part.slice(1)) : part,
                )
            : piece,
        ),
      ),
    );
  };
  form.oninput = () => {
    result.replaceChildren();
    form.querySelector(".error").textContent = "";
  };
  area.replaceChildren(form);
  enhance(form, config, false);
}
show(0);
