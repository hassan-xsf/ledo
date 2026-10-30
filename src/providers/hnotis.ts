import { credential } from "./config";

/**
 * hNotis: push notification to Hassan's PC + phone. Used for "interested"
 * replies. Key: HNOTIS_PASSWORD. Never throws, never blocks the caller for long.
 */
export async function notify(title: string, message: string): Promise<void> {
  try {
    const password = await credential("HNOTIS_PASSWORD");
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
