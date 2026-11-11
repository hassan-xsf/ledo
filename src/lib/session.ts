/**
 * Dashboard login sessions. The cookie is "<user>.<expiry>.<hmac>", signed with
 * that user's own password, so changing a password (or removing an intern from
 * TEAM_USERS) signs them out. Web Crypto only: runs in middleware (Edge) too.
 */

export const SESSION_COOKIE = "ledo_session";
export const SESSION_DAYS = 365;

export type Role = "admin" | "intern";

interface Account {
  user: string;
  password: string;
  role: Role;
}

export function accounts(): Account[] {
  const admin: Account = { user: process.env.ADMIN_USER || "admin", password: process.env.ADMIN_PASSWORD ?? "", role: "admin" };
  const team = (process.env.TEAM_USERS ?? "").split(",").flatMap((pair): Account[] => {
    const i = pair.indexOf(":");
    const user = pair.slice(0, i).trim();
    const password = pair.slice(i + 1).trim();
    return i > 0 && user && password ? [{ user, password, role: "intern" }] : [];
  });
  return [admin, ...team];
}

/** Compare without short-circuiting on the first differing character. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** The account matching these credentials, or null. */
export function checkLogin(user: string, password: string): Account | null {
  return accounts().find((a) => a.password && safeEqual(a.user, user) && safeEqual(a.password, password)) ?? null;
}

async function hmac(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signSession(account: Account, now = Date.now()): Promise<string> {
  const payload = `${encodeURIComponent(account.user)}.${now + SESSION_DAYS * 86_400_000}`;
  return `${payload}.${await hmac(account.password, payload)}`;
}

export async function verifySession(token: string | undefined, now = Date.now()): Promise<Account | null> {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 3 || !(Number(parts[1]) > now)) return null;
  let user: string;
  try {
    user = decodeURIComponent(parts[0]);
  } catch {
    return null;
  }
  const account = accounts().find((a) => a.password && a.user === user);
  if (!account) return null;
  return safeEqual(await hmac(account.password, `${parts[0]}.${parts[1]}`), parts[2]) ? account : null;
}
