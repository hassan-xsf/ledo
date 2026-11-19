import { extAuth } from "@/lib/ext/auth";
import { queue, type QueuePlatform, type QueueTab } from "@/lib/ext";
import { getSetting } from "@/lib/settings";

export async function GET(req: Request) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const params = new URL(req.url).searchParams;
  const t = params.get("tab");
  const tab: QueueTab = t === "mine" || t === "forms" || t === "viewed" ? t : "ready";
  const p = params.get("platform");
  const platform: QueuePlatform = p === "instagram" || p === "facebook" || p === "website" ? p : null;
  const { claimMinutes } = await getSetting("social");
  return Response.json({ ok: true, ...(await queue(tab, who.user, (params.get("q") ?? "").slice(0, 100), claimMinutes, platform)) });
}
