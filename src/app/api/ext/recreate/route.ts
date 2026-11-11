import { after } from "next/server";
import { jsonError } from "@/app/api/_lib/http";
import { extAuth } from "@/lib/ext/auth";
import { recreate, recreateSchema } from "@/lib/ext";
import { zodMessage } from "@/app/actions/result";

/** Builds take 20-60s, so answer 202 at once and run the pipeline after the response. */
export async function POST(req: Request) {
  const who = await extAuth(req);
  if (who instanceof Response) return who;
  const parsed = recreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, zodMessage(parsed.error));
  const res = await recreate(parsed.data, who.user);
  if (!res.ok) return jsonError(res.status, res.error, res.lead ? { lead: res.lead } : undefined);
  after(res.start);
  return Response.json({ ok: true, lead: res.lead }, { status: 202 });
}
