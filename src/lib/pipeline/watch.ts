import { and, count, eq, gte, isNull, like, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { jobRuns, leadEvents, leads, outreachMessages } from "@/db/schema";
import { localHour } from "@/lib/outreach/timezone";
import { getSettings } from "@/lib/settings";
import type { JobResult } from "@/lib/types";
import { notify } from "@/providers/hnotis";

/** US send windows (9-17 local, Eastern to Pacific) all overlap 11-17 Chicago; outside it a quiet hour is normal. */
const BUSY_HOURS = [11, 17] as const;
/** No real send for this long during busy hours, with leads due, means outreach is stuck. */
const STALL_MINUTES = 90;
const STALL_REPEAT_HOURS = 6;
/** Chicago hour the daily summary goes out (after the West Coast window closes). */
const SUMMARY_HOUR = 19;
const CHICAGO = "America/Chicago";

const STALL_SENT = "Stall alert sent";
const SUMMARY_SENT = "Daily summary sent";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

/** True if a watch run already sent this message since `since` (survives worker restarts). */
async function alreadySent(prefix: string, since: Date): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(jobRuns)
    .where(and(eq(jobRuns.job, "watch"), like(jobRuns.message, `%${prefix}%`), gte(jobRuns.startedAt, since)));
  return (row?.n ?? 0) > 0;
}

/**
 * watch: alerts (hNotis) when outreach quietly stops sending, and a daily summary.
 * Job failures and stuck jobs are alerted by the worker itself; a dead VM by the GitHub uptime check.
 */
export async function runWatchJob(): Promise<JobResult> {
  const now = new Date();
  const hour = localHour(now, CHICAGO);
  const messages: string[] = [];

  const { limits } = await getSettings();
  if ((limits.autoForm || limits.autoEmail) && hour >= BUSY_HOURS[0] && hour < BUSY_HOURS[1]) {
    const [due] = await db
      .select({ n: count() })
      .from(leads)
      .where(and(eq(leads.status, "demo_ready"), or(isNull(leads.nextAttemptAt), lte(leads.nextAttemptAt, now))));
    const [last] = await db
      .select({ at: sql<Date | null>`max(${outreachMessages.sentAt})` })
      .from(outreachMessages)
      .where(and(eq(outreachMessages.status, "sent"), eq(outreachMessages.dryRun, false)));
    const quietMin = last?.at ? (now.getTime() - new Date(last.at).getTime()) / 60_000 : Infinity;
    if ((due?.n ?? 0) > 0 && quietMin > STALL_MINUTES && !(await alreadySent(STALL_SENT, hoursAgo(STALL_REPEAT_HOURS)))) {
      const since = Number.isFinite(quietMin) ? `${Math.round(quietMin)} min` : "ever";
      await notify("Ledo: outreach stopped sending", `Nothing sent for ${since}, ${due!.n} leads are due. Check the worker log.`);
      messages.push(`${STALL_SENT}: quiet ${since}, ${due!.n} due`);
    }
  }

  if (hour >= SUMMARY_HOUR && !(await alreadySent(SUMMARY_SENT, hoursAgo(hour - SUMMARY_HOUR + 1)))) {
    const day = hoursAgo(24);
    const [sent] = await db
      .select({
        forms: sql<number>`count(distinct ${outreachMessages.leadId}) filter (where ${outreachMessages.channel} = 'form')`,
        emails: sql<number>`count(distinct ${outreachMessages.leadId}) filter (where ${outreachMessages.channel} = 'email')`,
      })
      .from(outreachMessages)
      .where(and(eq(outreachMessages.status, "sent"), eq(outreachMessages.dryRun, false), gte(outreachMessages.sentAt, day)));
    const byStatus = Object.fromEntries(
      (await db.select({ status: leads.status, n: count() }).from(leads).groupBy(leads.status)).map((r) => [r.status, r.n]),
    );
    const [built] = await db.select({ n: count() }).from(leads).where(gte(leads.demoReadyAt, day));
    const [replies] = await db
      .select({ n: count() })
      .from(leadEvents)
      .where(and(eq(leadEvents.toStatus, "replied"), gte(leadEvents.createdAt, day)));
    const text =
      `Last 24h: ${sent?.forms ?? 0} forms, ${sent?.emails ?? 0} emails sent, ${built?.n ?? 0} demos built, ${replies?.n ?? 0} replies. ` +
      `Waiting: ${byStatus.demo_ready ?? 0} demo ready, ${byStatus.handoff ?? 0} for a person (Forms tab), ${byStatus.failed ?? 0} failed (retried).`;
    await notify("Ledo daily summary", text);
    messages.push(`${SUMMARY_SENT}: ${text}`);
  }

  return { processed: messages.length, succeeded: messages.length, failed: 0, message: messages.join(" | ") || "All quiet" };
}
