import { errorMessage, jsonError } from "@/app/api/_lib/http";
import { extAuth } from "@/lib/ext/auth";
import { formFor } from "@/lib/ext";
import { leadRef, type Params } from "../params";

/** Claim a handoff lead and get what the Fill button types into its contact form. */
export async function POST(req: Request, ctx: Params) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const ref = await leadRef(ctx);
  if (ref instanceof Response) return ref;
  if (ref.kind !== "website") return jsonError(400, "Social leads have no contact form");
  try {
    const res = await formFor(ref.id, who.user);
    return res.ok ? Response.json(res) : jsonError(res.status, res.error);
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
