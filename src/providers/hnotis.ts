import { credential } from "./config";

/**
 * hNotis: push notification to Hassan's PC + phone. Used only for the
 * sending started/ended notices. Key: HNOTIS_PASSWORD. Never throws, never blocks the caller for long.
 */
export async function notify(title: string, message: string): Promise<void> {
  try {
    // The DB lookup gets 3 s: alerts about a hung DB must still go out (env is the fallback).
    const fromDb = await Promise.race([credential("HNOTIS_PASSWORD"), new Promise<string>((r) => setTimeout(() => r(""), 3_000).unref())]).catch(() => "");
    const password = fromDb || process.env.HNOTIS_PASSWORD?.trim() || "";
    if (!password) return;
    await fetch("https://noti.ihassn.com/api/noti/hit", {
      method: "POST",
      headers: { Authorization: `Bearer ${password}` },
      body: JSON.stringify({ title, message }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch (err) {
    console.warn(`[hnotis] ${err instanceof Error ? err.message : String(err)}`);
  }
}
