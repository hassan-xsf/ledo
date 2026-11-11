import { extAuth } from "@/lib/ext/auth";
import { queue } from "@/lib/ext";
import { getSetting } from "@/lib/settings";

export async function GET(req: Request) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const params = new URL(req.url).searchParams;
  const tab = params.get("tab") === "mine" ? "mine" : "ready";
  const { claimMinutes } = await getSetting("social");
  return Response.json({ ok: true, items: await queue(tab, who.user, (params.get("q") ?? "").slice(0, 100), claimMinutes) });
}
