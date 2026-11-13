import { jsonError } from "@/app/api/_lib/http";
import { extAuth } from "@/lib/ext/auth";
import { loadCard, removeMine } from "@/lib/ext";
import { leadRef, type Params } from "./params";

export async function GET(req: Request, ctx: Params) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const ref = await leadRef(ctx);
  if (ref instanceof Response) return ref;
  const lead = await loadCard(ref.kind, ref.id);
  return lead ? Response.json({ ok: true, lead }) : jsonError(404, "Lead not found");
}

export async function DELETE(req: Request, ctx: Params) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const ref = await leadRef(ctx);
  if (ref instanceof Response) return ref;
  const res = await removeMine(ref.kind, ref.id, who.user);
  return res.ok ? Response.json(res) : jsonError(res.status, res.error);
}
