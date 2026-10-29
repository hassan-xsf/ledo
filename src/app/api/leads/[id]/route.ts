import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { leadEvents, leads, outreachMessages } from "@/db/schema";
import { requireApiAuth } from "../../_lib/auth";
import { errorMessage, jsonError, parsePositiveInt } from "../../_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/leads/:id — the lead with its timeline (newest first) and outreach messages. */
export async function GET(req: Request, { params }: Ctx): Promise<Response> {
  const denied = requireApiAuth(req);
  if (denied) return denied;

  const id = parsePositiveInt((await params).id);
  if (!id) return jsonError(400, "Lead id must be a positive integer");

  try {
    const [lead] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
    if (!lead) return jsonError(404, `Lead ${id} not found`);
    const [events, outreach] = await Promise.all([
      db.select().from(leadEvents).where(eq(leadEvents.leadId, id)).orderBy(desc(leadEvents.createdAt), desc(leadEvents.id)),
      db.select().from(outreachMessages).where(eq(outreachMessages.leadId, id)).orderBy(desc(outreachMessages.createdAt)),
    ]);
    return Response.json({ ok: true, lead, events, outreach });
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
