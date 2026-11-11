import { getStore, setStore } from "./storage";

export class ApiError extends Error {
  constructor(message: string, public status: number, public code: string, public data: any = null) {
    super(message);
  }
}

const MESSAGES: Record<string, string> = {
  extension_disabled: "The admin turned the extension off.",
  already_a_lead: "This business is already a lead.",
};

async function request(url: string, init: RequestInit) {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(`Can't reach Ledo at ${new URL(url).origin}`, 0, "network");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    throw new ApiError(MESSAGES[code] ?? (data?.error ? String(data.error) : `Ledo returned ${res.status}`), res.status, code, data);
  }
  return data;
}

/** Authenticated call. 401 signs out, 403 extension_disabled flips the disabled flag; the panel reacts via storage events. */
export async function call<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const { auth } = await getStore();
  if (!auth) throw new ApiError("Signed out", 401, "signed_out");
  try {
    return await request(auth.serverUrl + path, {
      method: opts.method ?? (opts.body ? "POST" : "GET"),
      headers: { Authorization: `Bearer ${auth.token}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) await chrome.storage.local.remove("auth");
    if (e instanceof ApiError && e.code === "extension_disabled") await setStore({ disabled: true });
    throw e;
  }
}

export async function login(serverUrl: string, user: string, password: string) {
  const base = serverUrl.trim().replace(/\/+$/, "");
  try {
    new URL(base);
  } catch {
    throw new ApiError("Enter a full server URL, like https://ledo.ihassn.com", 0, "bad_url");
  }
  const data = await request(base + "/api/ext/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user, password }),
  }).catch((e) => {
    if (e instanceof ApiError && e.status === 401) e.message = "Wrong username or password.";
    throw e;
  });
  await setStore({ auth: { serverUrl: base, token: data.token, user: data.user, role: data.role }, serverUrl: base, disabled: false });
}
