(() => {
  type Info = { end: number; switches: number; links: number };
  let info: Info | null = null,
    attached = "",
    timer: number | undefined;
  const bar = document.createElement("div");
  bar.id = "open-quiz-focus";
  const root = bar.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host{display:block;position:sticky;top:0;z-index:10}
    aside{font:16px/1.45 var(--oq-font,system-ui);background:var(--oq-violet-wash,#f6f2fe);color:var(--oq-wine,#4a0d2f);
      padding:10px 18px;display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;
      border-bottom:1px solid var(--oq-border,#e8e0e4)}
    aside.on{background:var(--oq-wine,#4a0d2f);color:white}
    button,select{font:inherit;border-radius:14px;min-height:48px;padding:6px 12px;cursor:pointer}
    select{border:1px solid var(--oq-border-strong,#8c7782);color:inherit;background:white}
    button{border:0;background:var(--oq-wine,#4a0d2f);color:white;font-weight:700}
    .on button{background:white;color:var(--oq-wine,#4a0d2f)}
    button:focus-visible,select:focus-visible{outline:3px solid var(--oq-violet,#7440f5);outline-offset:2px}
    .on button:focus-visible{outline-color:var(--oq-violet-on-dark,#ae90ff)}
    p{flex:1 1 280px;max-width:660px;margin:0} strong{display:block}
    span{font-variant-numeric:tabular-nums}
    @media(max-width:640px){
      aside{font-size:15px;padding:8px 12px;gap:6px 10px}
      aside.on{display:grid;grid-template-columns:minmax(0,1fr) auto;line-height:1.3}
      .on p{grid-row:1/3}
      .on #time{text-align:center}
      .on button{min-height:44px}
    }
    [hidden]{display:none}
    </style>
    <aside aria-label="Open Quiz Focus"><p><strong>Open Quiz Focus</strong>
    <span role="status"></span></p>
    <select aria-label="Focus duration"><option value="1">1 minute</option><option value="5" selected>5 minutes</option><option value="15">15 minutes</option><option value="30">30 minutes</option></select>
    <span id="time" aria-label="Time left in focus"></span><button>Start focus</button></aside>`;
  const button = root.querySelector("button")!,
    select = root.querySelector("select")!;
  const status = root.querySelector("span")!,
    time = root.querySelector("#time")!;
  const note =
    "Block outside links and return to this tab when switching tabs in this window. Counts stay here until you stop.";
  const send = async (kind: string) => {
    try {
      const result = await chrome.runtime.sendMessage({
        kind,
        minutes: Number(select.value),
      });
      if (result?.error) status.textContent = result.error;
    } catch {
      render(null);
      status.textContent = "Focus unavailable. Reload to reconnect.";
    }
  };
  const tick = () => {
    if (!info) return;
    const seconds = Math.ceil((info.end - Date.now()) / 1000);
    if (seconds <= 0) {
      stop();
      return;
    }
    time.textContent = Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
  };
  function render(next: Info | null) {
    info = next;
    window.clearInterval(timer);
    root.querySelector("aside")!.classList.toggle("on", !!info);
    button.textContent = info ? "End focus" : "Start focus";
    select.hidden = !!info;
    status.textContent = info
      ? "Outside links blocked " +
        info.links +
        " · Tab returns " +
        info.switches +
        " · Only on this device"
      : note;
    time.textContent = "";
    if (info) {
      tick();
      if (info) timer = window.setInterval(tick, 1000);
    }
  }
  function stop() {
    render(null);
    void send("stop");
  }
  button.onclick = (e) => {
    if (!e.isTrusted) return;
    if (info) stop();
    else {
      button.disabled = true;
      status.textContent = "Starting focus…";
      void send("start").finally(() => {
        button.disabled = false;
      });
    }
  };
  function sync() {
    const player = document.querySelector(
      "form.player,[data-open-quiz-player]",
    );
    const active =
      !!player &&
      /^#student\/[^/]+\/[^/]+\/practice\/[^/]+$/.test(location.hash);
    if (attached && (!active || attached !== location.hash)) {
      attached = "";
      if (info) stop();
      bar.remove();
    }
    if (active && !attached) {
      attached = location.hash;
      render(null);
      document.body.prepend(bar);
    }
  }
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (!attached) return;
    render(message.focus);
    reply(true);
  });
  function blockLink(event: MouseEvent) {
    if (!info || info.end <= Date.now()) return;
    const target = event
      .composedPath()
      .find((el) => el instanceof HTMLAnchorElement);
    if (
      !(target instanceof HTMLAnchorElement) ||
      !target.href ||
      target.origin === location.origin
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void send("link");
  }
  window.addEventListener("click", blockLink, true);
  window.addEventListener("auxclick", blockLink, true);
  window.addEventListener("hashchange", sync);
  window.addEventListener("pagehide", () => {
    if (info) stop();
  });
  new MutationObserver(sync).observe(document.body, {
    childList: true,
    subtree: true,
  });
  sync();
})();
