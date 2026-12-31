import { apiResult } from "./ui.js";

export function api(token) {
  return async (path, method = "GET", body, key) => {
    const headers = {Authorization:"Bearer " + token};
    if (body) headers["Content-Type"] = "application/json";
    if (key) headers["Idempotency-Key"] = key;
    const r = await fetch("/api/v1" + path, {method,headers,body:JSON.stringify(body),redirect:"error"});
    if (r.status === 204) return;
    return apiResult(r);
  };
}

export async function session() {
  const r = await fetch("/tour/session",{method:"POST",headers:{"X-OQ-Demo":"1"}});
  if (!r.ok) throw Error("The local demo could not start.");
  return r.json();
}
export const reset = null;
