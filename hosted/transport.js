async function request(path, method = "GET", body, key, token) {
  const headers = { "X-OpenQuizMe": "1" };
  if (token) {
    if (token.startsWith("profile:")) headers["X-OQ-Profile"] = token.slice(8);
    else headers.Authorization = "Bearer " + token;
  }
  if (body) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;
  const result = await fetch("/api/v1" + path, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
    credentials: "same-origin",
  });
  if (result.status === 429) throw Error("Please wait a minute and try again.");
  const data = await result.json().catch(() => null);
  if (!result.ok || !data) throw Error(data?.detail || "The school could not be reached. Try again.");
  return data;
}

export function api(token) {
  // One shared request for every question in a teacher's assignment view.
  // This cache lives only for that render. Each refresh gets a new client.
  let bank;
  return async (path, method = "GET", body, key) => {
    if (method === "GET" && path.startsWith("/items/") && token.startsWith("profile:")) {
      bank ??= request("/items", "GET", null, null, token);
      const found = (await bank).data.find((q) => q.id === path.slice(7));
      if (found) return found;
    }
    return request(path, method, body, key, token);
  };
}
export async function reset() {
  await request("/demo/fresh", "POST");
  history.replaceState(null, "", "/#teacher");
  location.reload();
}
async function leave() {
  await request("/demo/leave", "POST");
  history.replaceState(null, "", "/#teacher");
  location.reload();
}
async function join(code) {
  const r = await request("/demo/join", "POST", { code });
  history.replaceState(
    null,
    "",
    "/#student/" + r.learnerId + (r.assignmentId ? "/" + r.classId + "/practice/" + r.assignmentId : ""),
  );
}
export async function session() {
  let error;
  if (location.hash.startsWith("#join/")) {
    const code = location.hash.slice(6);
    history.replaceState(null, "", "/");
    try {
      await join(code);
    } catch (e) {
      error = e.message;
    }
  }
  const data = await request("/demo/session", "POST");
  for (const p of data.accounts || []) p.token = "profile:" + p.id;
  return {
    ...data,
    hosted: true,
    error,
    leave,
    join: async (code) => {
      await join(code);
      location.reload();
    },
  };
}
