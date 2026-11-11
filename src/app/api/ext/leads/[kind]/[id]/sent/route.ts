import { errorMessage, jsonError } from "@/app/api/_lib/http";
import { zodMessage } from "@/app/actions/result";
import { extAuth } from "@/lib/ext/auth";
import { markSent, sentSchema } from "@/lib/ext";
import { leadRef, type Params } from "../params";

export async function POST(req: Request, ctx: Params) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const ref = await leadRef(ctx);
  if (ref instanceof Response) return ref;
  const parsed = sentSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, zodMessage(parsed.error));
  try {
    const res = await markSent(ref.kind, ref.id, who.user, parsed.data);
    return res.ok ? Response.json(res) : jsonError(res.status, res.error);
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
