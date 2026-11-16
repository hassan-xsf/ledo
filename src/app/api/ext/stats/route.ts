import { errorMessage, jsonError } from "@/app/api/_lib/http";
import { extAuth } from "@/lib/ext/auth";
import { byDay, workStats } from "@/lib/queries/stats";

/** The signed-in person's own forms / DMs / skips per UTC day, newest first. */
export async function GET(req: Request) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  try {
    return Response.json({ ok: true, today: new Date().toISOString().slice(0, 10), days: byDay(await workStats(90), who.user) });
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
