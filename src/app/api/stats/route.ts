import { count, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, leads, outreachMessages } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { LEAD_STATUSES, OUTREACH_STATUSES, type LeadStatus, type OutreachStatus } from "@/lib/types";
import { requireApiAuth } from "../_lib/auth";
import { errorMessage, jsonError } from "../_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Midnight UTC today, the same window the daily outreach cap uses. */
const startOfUtcDay = sql`(date_trunc('day', now() at time zone 'utc') at time zone 'utc')`;

/**
 * GET /api/stats — lead counts by status, and today's outreach split by
 * status, channel and dry runs.
 */
export async function GET(req: Request): Promise<Response> {
  const denied = requireApiAuth(req);
  if (denied) return denied;

  try {
    const [byStatusRows, todayRows, [{ activeCampaigns }], limits] = await Promise.all([
      db.select({ status: leads.status, n: count() }).from(leads).groupBy(leads.status),
      db
        .select({
          status: outreachMessages.status,
          channel: outreachMessages.channel,
          dryRun: outreachMessages.dryRun,
          n: count(),
        })
        .from(outreachMessages)
        .where(gte(outreachMessages.createdAt, startOfUtcDay))
        .groupBy(outreachMessages.status, outreachMessages.channel, outreachMessages.dryRun),
      db.select({ activeCampaigns: count() }).from(campaigns).where(eq(campaigns.active, true)),
      getSetting("limits"),
    ]);

    const byStatus = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
    for (const r of byStatusRows) byStatus[r.status] = r.n;
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);

    const counts = Object.fromEntries(OUTREACH_STATUSES.map((s) => [s, 0])) as Record<OutreachStatus, number>;
    const today = { ...counts, byChannel: { form: 0, email: 0 }, dryRun: 0, dailyCap: limits.dailyOutreachCap };
    for (const r of todayRows) {
      today[r.status] += r.n;
      if (r.status !== "sent") continue;
      today.byChannel[r.channel] += r.n;
      if (r.dryRun) today.dryRun += r.n;
    }

    return Response.json({ ok: true, leads: { total, byStatus }, today, activeCampaigns });
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
