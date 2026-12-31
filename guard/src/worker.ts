import { duration, quizRules } from "./rules.js";

type Session = {
  tabId: number;
  windowId: number;
  doc: string;
  end: number;
  switches: number;
  links: number;
};
const store = chrome.storage.session;
const alarm = "finish";
const dnr = chrome.declarativeNetRequest;
const read = async () =>
  (await store.get("focus")).focus as Session | undefined;
const publish = async (s: Session, on: boolean) => {
  const payload = on
    ? { end: s.end, switches: s.switches, links: s.links }
    : null;
  return chrome.tabs
    .sendMessage(s.tabId, { focus: payload }, { documentId: s.doc })
    .catch(() => false);
};
async function end(s?: Session) {
  await dnr.updateSessionRules({ removeRuleIds: [1, 2] });
  await store.remove("focus");
  await chrome.alarms.clear(alarm);
  void chrome.action.setBadgeText({ text: "" });
  if (s) await publish(s, false);
}
let pending = Promise.resolve();
function act(fn: (s?: Session) => Promise<void>) {
  // Serialize close, expiry and switch events. Never re-create a session after stop.
  const job = pending.then(async () => {
    let s = await read();
    if (s && s.end <= Date.now()) {
      await end(s);
      s = undefined;
    }
    await fn(s);
  });
  pending = job.catch(async () => end(await read())).catch(() => {});
  return job;
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const tabId = sender.tab?.id,
    doc = sender.documentId,
    url = sender.url;
  if (
    tabId === undefined ||
    !doc ||
    !url ||
    sender.frameId !== 0 ||
    sender.id !== chrome.runtime.id
  )
    return;
  act(async (s) => {
    if (message.kind === "start") {
      const tab = await chrome.tabs.get(tabId);
      if (s || !tab.active || tab.incognito) {
        respond({
          error:
            "Use the current quiz tab in a regular window. End any other focus session first.",
        });
        return;
      }
      const state: Session = {
        tabId,
        windowId: tab.windowId,
        doc,
        end: Date.now() + duration(message.minutes),
        switches: 0,
        links: 0,
      };
      await store.set({ focus: state });
      await chrome.alarms.create(alarm, { when: state.end });
      await dnr.updateSessionRules({
        removeRuleIds: [1, 2],
        addRules: quizRules(tabId, url),
      });
      void chrome.action.setBadgeText({ text: "ON" });
      if (!(await publish(state, true))) await end(state);
    } else if (s && tabId === s.tabId && doc === s.doc) {
      if (message.kind === "stop") await end(s);
      if (message.kind === "link") {
        s.links++;
        await store.set({ focus: s });
        if (!(await publish(s, true))) await end(s);
      }
    }
    respond({ ok: true });
  }).catch(() =>
    respond({ error: "Could not apply focus. Try again from the quiz." }),
  );
  return true;
});
chrome.tabs.onActivated.addListener(
  ({ tabId, windowId }) =>
    void act(async (s) => {
      if (!s || windowId !== s.windowId || tabId === s.tabId) return;
      s.switches++;
      if (!(await publish(s, true))) return end(s);
      await store.set({ focus: s });
      await chrome.tabs.update(s.tabId, { active: true });
    }),
);
const close = (id: number) =>
  void act(async (s) => {
    if (s?.tabId === id) await end(s);
  });
chrome.tabs.onRemoved.addListener(close);
chrome.tabs.onDetached.addListener(close);
chrome.tabs.onReplaced.addListener((_added, removed) => close(removed));
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === "complete")
    void act(async (s) => {
      if (s?.tabId === id && !(await publish(s, true))) await end(s);
    });
});
chrome.action.onClicked.addListener(() => void act(end));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === alarm)
    void act(async (s) => {
      if (!s) await end();
    });
});
