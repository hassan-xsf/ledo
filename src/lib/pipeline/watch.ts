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
const CHICAGO = "America/Chicago";
/** Send windows are in each lead's local time: Eastern opens an hour before Chicago, Pacific closes two hours after. */
const EASTERN_AHEAD = 1;
const PACIFIC_BEHIND = 2;

const START_SENT = "Start notice sent";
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
 * watch: hNotis when the sending period starts, an alert if outreach quietly stops, and a summary when it ends.
 * Job failures and stuck jobs are alerted by the worker itself; a dead VM by the GitHub uptime check.
 */
export async function runWatchJob(): Promise<JobResult> {
  const now = new Date();
  const hour = localHour(now, CHICAGO);
  const messages: string[] = [];

  const { limits } = await getSettings();
  const autoSend = limits.autoForm || limits.autoEmail;
  const startHour = (limits.sendWindowStartHour - EASTERN_AHEAD + 24) % 24;
  const summaryHour = (limits.sendWindowEndHour + PACIFIC_BEHIND) % 24;

  if (autoSend && hour >= startHour && hour < summaryHour && !(await alreadySent(START_SENT, hoursAgo(hour - startHour + 1)))) {
    const [due] = await db.select({ n: count() }).from(leads).where(eq(leads.status, "demo_ready"));
    const text = `Sending started (East Coast ${limits.sendWindowStartHour}:00). ${due?.n ?? 0} demos waiting. ` +
      `Caps today: ${limits.dailyOutreachCap} total, ${limits.dailyEmailCap} emails. Forms ${limits.autoForm ? "on" : "off"}, emails ${limits.autoEmail ? "on" : "off"}.`;
    await notify("Ledo: sending started", text);
    messages.push(`${START_SENT}: ${text}`);
  }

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

  if (hour >= summaryHour && !(await alreadySent(SUMMARY_SENT, hoursAgo(hour - summaryHour + 1)))) {
    const day = hoursAgo(24);
    const [sent] = await db
      .select({
        forms: sql<number>`count(*) filter (where ${outreachMessages.channel} = 'form' and ${outreachMessages.status} = 'sent')`,
        emails: sql<number>`count(*) filter (where ${outreachMessages.channel} = 'email' and ${outreachMessages.status} = 'sent')`,
        formFails: sql<number>`count(*) filter (where ${outreachMessages.channel} = 'form' and ${outreachMessages.status} = 'failed')`,
        emailFails: sql<number>`count(*) filter (where ${outreachMessages.channel} = 'email' and ${outreachMessages.status} = 'failed')`,
      })
      .from(outreachMessages)
      .where(and(eq(outreachMessages.dryRun, false), gte(outreachMessages.createdAt, day)));
    const moved = Object.fromEntries(
      (
        await db
          .select({ to: leadEvents.toStatus, n: sql<number>`count(distinct ${leadEvents.leadId})` })
          .from(leadEvents)
          .where(and(eq(leadEvents.type, "status_change"), gte(leadEvents.createdAt, day)))
          .groupBy(leadEvents.toStatus)
      ).map((r) => [r.to, Number(r.n)]),
    );
    const byStatus = Object.fromEntries(
      (await db.select({ status: leads.status, n: count() }).from(leads).groupBy(leads.status)).map((r) => [r.status, r.n]),
    );
    const [built] = await db.select({ n: count() }).from(leads).where(gte(leads.demoReadyAt, day));
    const [replies] = await db
      .select({ n: count() })
      .from(leadEvents)
      .where(and(eq(leadEvents.toStatus, "replied"), gte(leadEvents.createdAt, day)));
    const text =
      `Contacted ${moved.contacted ?? 0} businesses. Sent: ${sent?.forms ?? 0} forms, ${sent?.emails ?? 0} emails. ` +
      `Failed: ${sent?.formFails ?? 0} form tries, ${sent?.emailFails ?? 0} emails. To a person: ${moved.handoff ?? 0}. ` +
      `Demos built ${built?.n ?? 0}, replies ${replies?.n ?? 0}. ` +
      `Waiting: ${byStatus.demo_ready ?? 0} demo ready, ${byStatus.handoff ?? 0} in the Forms tab, ${byStatus.failed ?? 0} failed (retried later).`;
    await notify("Ledo: sending ended, today's summary", text);
    messages.push(`${SUMMARY_SENT}: ${text}`);
  }

  return { processed: messages.length, succeeded: messages.length, failed: 0, message: messages.join(" | ") || "All quiet" };
}
