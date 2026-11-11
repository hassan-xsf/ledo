import { credentialList } from "./config";

/**
 * Serper calls, rotating through every key in SERPER_API_KEY ("key1, key2").
 * Each call starts at the next key; a key that's out of credits or rejected
 * is skipped for the rest of the process.
 */

let next = 0;
const dead = new Set<string>();

export async function serperPost(path: "places" | "search", body: object): Promise<{ res: Response; json: Record<string, unknown> }> {
  const keys = (await credentialList("SERPER_API_KEY")).filter((k) => !dead.has(k));
  if (!keys.length) throw new Error("Serper: no usable API key (all out of credits or rejected)");
  let last: { res: Response; json: Record<string, unknown> } | null = null;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[(next + i) % keys.length];
    const res = await fetch(`https://google.serper.dev/${path}`, {
      method: "POST",
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    last = { res, json };
    if ([400, 401, 403].includes(res.status) && /credit|key|unauthori[sz]ed|forbidden/i.test(String(json.message ?? ""))) {
      dead.add(key);
      continue;
    }
    next = (next + i + 1) % keys.length;
    return last;
  }
  return last!;
}
