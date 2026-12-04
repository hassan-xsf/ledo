import { extAuth } from "@/lib/ext/auth";
import { env } from "@/lib/env";
import { getSettings } from "@/lib/settings";

export async function GET(req: Request) {
  const who = await extAuth(req, { allowDisabled: true });
  if (who instanceof Response) return who;
  const { extension, niches, offer } = await getSettings();
  return Response.json({ ok: true, ...who, enabled: extension.enabled, niches: niches.list, demoDomain: env.DEMO_BASE_DOMAIN, products: offer.mode === "products" });
}
