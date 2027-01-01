const form = document.querySelector("form");
const error = document.querySelector("#error");
const submit = form.querySelector("button");
function problem(message) {
  error.textContent = message;
  error.hidden = false;
  error.focus();
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if (data.password !== data.confirm)
    return problem("The two passwords don’t match. Please enter them again.");
  delete data.confirm;
  data.code = data.code.trim();
  data.school = data.school.trim();
  data.name = data.name.trim();
  error.hidden = true;
  submit.disabled = true;
  try {
    const response = await fetch("/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (response.status === 403)
      return problem(
        "Check the setup code and that you opened the configured school address.",
      );
    if (response.status === 422)
      return problem(
        "Check both names, the school code, username and password length.",
      );
    if ([404, 409].includes(response.status))
      return problem("Setup has closed. Reload this page to sign in.");
    if (response.status !== 201) throw Error();
    form.reset();
    form.hidden = true;
    document.querySelector("#school").textContent = data.schoolCode;
    document.querySelector("#username").textContent = data.username;
    const ready = document.querySelector("#ready");
    ready.hidden = false;
    ready.querySelector("h2").focus();
  } catch {
    problem(
      "Couldn’t confirm setup. Reload this page to check whether your school is ready.",
    );
  } finally {
    submit.disabled = false;
  }
});
