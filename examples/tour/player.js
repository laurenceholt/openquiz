import { countdown } from "./open-quiz-motion.js";
import { h, back, button, guarded, all } from "./ui.js";

// Only these fixed messages can appear as student feedback.
export const messages = {
  check_units: "Check the units in your answer.",
  check_sign: "Check the sign of your answer.",
  read_again: "Read the question again.",
  show_steps: "Write down your steps.",
  try_again: "Give this another try.",
  well_done: "Well done!",
};
export async function startScreen(ctx, path) {
  if (!ctx.delivery) return;
  const task = (await all(ctx.call, ctx.root + "/practice")).find(
    (t) => t.id === ctx.detail,
  );
  if (!task || task.answeredCount === task.itemCount) return;
  if (task.finished) {
    if (task.hasWork !== false) return;
    return h("div", "narrow", back(ctx.base, "My assignments"),
      h("h1", "", task.title), h("p", "", "Time is up. No answers were submitted."),
      h("p", "", task.pointsEarned == null ? "Your teacher will release the results."
        : task.pointsEarned + " of " + task.pointsPossible + " points"));
  }
  const now = Date.parse(task.serverNow);
  const locked = task.paused
    ? "Your teacher has paused this assignment."
    : Date.parse(task.opensAt) > now
      ? "Opens " + new Date(task.opensAt).toLocaleString()
      : Date.parse(task.deadline || task.closesAt) <= now
        ? "The time for this assignment has ended."
        : null;
  if (!locked && (!task.timeLimitMinutes || task.startedAt)) return;
  const box = h("div", "");
  return h(
    "div",
    "narrow",
    back(ctx.base, "My assignments"),
    h(
      "section",
      "panel padded",
      h("h1", "", task.title),
      h(
        "p",
        "",
        locked ||
          "You have " +
            (task.timeLimitMinutes + task.extraMinutes) +
            " minutes. The timer keeps running if you leave.",
      ),
      !locked &&
        task.closesAt &&
        h(
          "p",
          "muted",
          "Closes " +
            new Date(task.closesAt).toLocaleString() +
            " even if you have time left.",
        ),
      box,
      !locked &&
        button(
          "Start timer",
          guarded(async ({ currentTarget }) => {
            if (task.mode === "practice") {
              currentTarget.hidden = true;
              try {
                const finished = await countdown(box, {
                  images: "/tour",
                  signal: ctx.signal,
                });
                if (!finished || !box.isConnected) return;
              } finally {
                currentTarget.hidden = false;
                box.replaceChildren();
              }
            }
            await ctx.call(path + "/start", "POST", {});
            await ctx.refresh();
          }),
          "btn",
        ),
    ),
  );
}
export function setupPlayer(ctx, frame, task, path) {
  const clock = h("span", "timer");
  const note = h(
    "p",
    "footnote",
    task.mode === "assessment"
      ? "Assessment · Submit each answer once. "
      : "Practice · Your first answer counts. ",
    ctx.delivery &&
      (ctx.journal ? "Your teacher can see when you leave this tab and how soon you answer after returning." : "Your teacher can see when you leave this tab.") +
        (task.blockPaste ? " Pasting is blocked and counted." : ""),
  );
  let stop = () => {};
  let lifetime = ctx.signal;
  if (ctx.delivery) {
    const send = (kind) =>
      ctx.call(path + "/signals", "POST", { kind }).catch(() => {});
    const controller = new AbortController(),
      { signal } = controller;
    lifetime = signal;
    let timer;
    stop = () => {
      controller.abort();
      clearInterval(timer);
    };
    ctx.signal.addEventListener("abort", stop, { once: true });
    if (ctx.personal) window.addEventListener("pagehide", stop, { once: true, signal });
    if (ctx.signal.aborted) stop();
    const cover = h(
      "div",
      "cover",
      h("h2", "", "Ready to continue?"),
      button(
        "Resume",
        () => {
          cover.remove();
          frame.hidden = false;
        },
        "btn",
      ),
    );
    signal.addEventListener("abort", () => {
      cover.remove();
      frame.hidden = false;
    });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (!frame.isConnected) return;
        if (document.hidden) {
          frame.hidden = true;
          frame.after(cover);
          send("hidden");
        } else send("returned");
      },
      { signal },
    );
    if (task.blockPaste) {
      frame.addEventListener(
        "paste",
        (e) => {
          e.preventDefault();
          send("paste_blocked");
          const error = frame.querySelector(".error");
          if (error) error.textContent = "Type your own answer here.";
        },
        { signal },
      );
      for (const e of ["drop", "copy", "cut"])
        frame.addEventListener(e, (event) => event.preventDefault(), {
          signal,
        });
      frame.addEventListener(
        "beforeinput",
        (e) => {
          if (e.inputType === "insertFromPaste") e.preventDefault();
        },
        { signal },
      );
    }
    if (task.deadline && !signal.aborted) {
      const end =
        performance.now() +
        Date.parse(task.deadline) -
        Date.parse(task.serverNow);
      const tick = () => {
        const left = Math.ceil((end - performance.now()) / 1000);
        if (left <= 0) {
          stop();
          if (task.finished === false) {
            void ctx.refresh();
            return;
          }
          frame.replaceChildren(
            back(ctx.base, "My assignments"),
            h("h2", "", "Time is up"),
            h("p", "", "Your submitted answers are saved."),
            button(
              "Check for extra time",
              () => ctx.refresh(),
              "btn secondary",
            ),
          );
          return;
        }
        clock.textContent =
          Math.floor(left / 60) +
          ":" +
          String(left % 60).padStart(2, "0") +
          " left";
      };
      timer = setInterval(tick, 1000);
      tick();
    }
  }
  return { clock, note, stop, signal: lifetime };
}
export function answerFrom(form, item) {
  const data = new FormData(form);
  if (item.itemType === "WrittenResponse") return data.get("writing");
  if (item.config.input === "text") return data.get("text");
  return item.itemType === "ShortAnswer"
    ? data.get("number").trim()
    : item.itemType === "Matching"
      ? Object.fromEntries([...data].filter(([, v]) => v))
      : data.getAll("option");
}
// The steps field has no form name. Matching target IDs are supplied by the
// author and may themselves be called "working".
export function responseFrom(form, item) {
  const working = form.querySelector(".optionalWork textarea")?.value;
  return { answer: answerFrom(form, item), ...(working?.trim() && { working }) };
}

export function restore(form, item, answer, working) {
  if (answer == null) return;
  for (const el of form.querySelectorAll("select,input,textarea")) {
    if (el.closest(".optionalWork")) {
      if (working && el.tagName === "TEXTAREA") {
        el.closest("details").open = true;
        el.value = working;
        el.dispatchEvent(new Event("change"));
      }
      continue;
    }
    if (el.type === "text" || el.tagName === "TEXTAREA") el.value = answer;
    else if (el.tagName === "SELECT") el.value = answer[el.name] || "";
    else
      el.checked =
        item.itemType === "Matching"
          ? answer[el.name] === el.value
          : answer.includes(el.value);
  }
}

// Retry only this question's interrupted work. A return to connectivity can
// wake the timer early, but flaky Wi-Fi doesn't always fire an online event.
function waitForRetry(signal, delay) {
  return new Promise((resolve) => {
    function wake() {
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      signal.removeEventListener("abort", wake);
      resolve();
    }
    const timer = setTimeout(wake, delay);
    window.addEventListener("online", wake);
    signal.addEventListener("abort", wake);
  });
}

export async function retryRequest(
  signal,
  status,
  send,
  message = "Not saved yet. We'll keep trying.",
) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await send(attempt > 0);
    } catch (err) {
      // fetch rejects with TypeError. A truncated success body can also fail
      // during JSON decoding. Never keep retrying validation or permission errors.
      const transient =
        err instanceof TypeError ||
        err instanceof SyntaxError ||
        err.status === 408 ||
        err.status === 429 ||
        err.status >= 500;
      if (!transient || signal.aborted) throw err;
      if (status.textContent !== message) status.textContent = message;
      await waitForRetry(signal, Math.min(1000 * 2 ** attempt, 15000));
    }
  }
}

// Answers are strings, ordered arrays or flat matching maps. PostgreSQL can
// return a matching map's keys in a different order from the form.
function sameAnswer(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return (
    Array.isArray(a) === Array.isArray(b) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => a[key] === b[key])
  );
}

export function autosave(
  ctx,
  path,
  form,
  item,
  draft,
  status,
  runNumber,
  signal,
) {
  let pending, timer, latest, conflict, retries;
  let version = draft?.version || 0;
  const put = (payload) =>
    ctx.call(path + "/drafts/" + item.id, "PUT", {
      ...(runNumber > 1 && { runNumber }),
      ...payload,
      version,
    });

  async function write(payload, retry) {
    try {
      return await put(payload);
    } catch (err) {
      if (!retry || err.status !== 409 || signal.aborted) throw err;
      // A lost acknowledgement can make our own write look like a conflict.
      // Accept only that exact revision in the same run. Never overwrite it.
      const current = await ctx.call(path);
      const saved = current.drafts?.find((d) => d.itemId === item.id);
      if (
        current.runNumber === runNumber &&
        saved?.version === version + 1 &&
        sameAnswer(saved.answer, payload.answer) &&
        (saved.working ?? null) === (payload.working ?? null)
      )
        return saved;
      throw err;
    }
  }

  async function drain() {
    while (latest && !signal.aborted) {
      const payload = latest;
      latest = null;
      try {
        const result = await retryRequest(retries.signal, status, (retry) =>
          write(payload, retry),
        );
        version = result.version;
        if (!latest) status.textContent = "Draft saved";
      } catch (err) {
        if (signal.aborted || (retries.signal.aborted && err.status !== 409))
          return;
        status.textContent = err.message;
        if (err.status === 409) {
          conflict = err;
          return;
        }
      }
    }
  }

  // Keep at most one write in flight and one newer edit, even on long outages.
  function save() {
    clearTimeout(timer);
    if (!pending && latest && !conflict) {
      retries = new AbortController();
      pending = drain().finally(() => {
        pending = null;
      });
    }
  }

  // One best-effort keepalive for a last edit made just before navigation.
  // No retries can follow a student out of the quiz.
  function leave() {
    clearTimeout(timer);
    retries?.abort();
    if (latest && !pending && !conflict) {
      put(latest).catch(() => {});
      latest = null;
    }
  }
  return {
    input() {
      if (signal.aborted) return;
      if (conflict) {
        status.textContent = conflict.message;
        return;
      }
      signal.addEventListener("abort", leave, { once: true });
      latest = responseFrom(form, item);
      if (pending) return;
      status.textContent = "Saving…";
      clearTimeout(timer);
      timer = setTimeout(save, 450);
    },
    async submit() {
      clearTimeout(timer);
      latest = null;
      // The final answer supersedes any waiting draft. Let an in-flight
      // write finish first so we can still detect a version conflict.
      retries?.abort();
      signal.removeEventListener("abort", leave);
      await pending;
      if (conflict) throw conflict;
    },
  };
}
