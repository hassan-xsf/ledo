import { jsonError, safeDecode } from "../../_lib/http";
import { unsubscribeByToken } from "../../_lib/unsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/**
 * POST /api/unsubscribe/:token — RFC 8058 one-click unsubscribe. Mail clients
 * POST `List-Unsubscribe=One-Click` here when the user hits "Unsubscribe".
 * Public: the signed token is the authorisation.
 */
export async function POST(_req: Request, { params }: Ctx): Promise<Response> {
  const { token } = await params;
  try {
    const result = await unsubscribeByToken(safeDecode(token), { via: "one-click" });
    if (!result.ok) return jsonError(404, "Invalid or expired unsubscribe link");
    return Response.json({ ok: true, message: "You have been unsubscribed." });
  } catch (err) {
    console.error("[unsubscribe] one-click failed:", err);
    return jsonError(500, "Could not process the unsubscribe right now. Please try again later.");
  }
}
