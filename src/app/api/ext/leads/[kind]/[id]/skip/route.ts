import { errorMessage, jsonError } from "@/app/api/_lib/http";
import { zodMessage } from "@/app/actions/result";
import { extAuth } from "@/lib/ext/auth";
import { deferForm, skipForm, skipSchema, skipSocial } from "@/lib/ext";
import { leadRef, type Params } from "../params";

/** A person couldn't send a lead: a handoff form (broken, site down) is marked failed, a social lead skipped. */
export async function POST(req: Request, ctx: Params) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const ref = await leadRef(ctx);
  if (ref instanceof Response) return ref;
  const body = await req.json().catch(() => null);
  if (ref.kind === "social") {
    const note = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
    try {
      const res = await skipSocial(ref.id, who.user, note || "Couldn't send it");
      return res.ok ? Response.json(res) : jsonError(res.status, res.error);
    } catch (err) {
      return jsonError(500, errorMessage(err));
    }
  }
  if (body?.later === true) {
    try {
      const res = await deferForm(ref.id, who.user);
      return res.ok ? Response.json(res) : jsonError(res.status, res.error);
    } catch (err) {
      return jsonError(500, errorMessage(err));
    }
  }
  const parsed = skipSchema.safeParse(body);
  if (!parsed.success) return jsonError(400, zodMessage(parsed.error));
  try {
    const res = await skipForm(ref.id, who.user, parsed.data.reason);
    return res.ok ? Response.json(res) : jsonError(res.status, res.error);
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
