import { desc, eq, gte, sql, type AnyColumn } from "drizzle-orm";
import { db } from "@/db";
import { jobRuns, leadEvents, leads, outreachMessages } from "@/db/schema";
import type { LeadStatus } from "@/lib/types";
import { getJobHealth } from "./jobs";

export { getJobHealth };

/** Start of the current UTC day (the outreach cap is per UTC day). */
export function startOfUtcDay(offsetDays = 0): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d;
}

export interface FunnelStage {
  key: string;
  label: string;
  /** Leads that ever reached this stage. */
  reached: number;
  /** Leads sitting in this stage right now. */
  current: number;
}

const int = (expr: ReturnType<typeof sql>) => sql<number>`(${expr})::int`.mapWith(Number);

/**
 * "Reached" counts use the milestone timestamps (and terminal statuses) so a
 * lead that later failed or was paused still counts for the stages it passed.
 */
export async function getFunnel(products = false): Promise<{ stages: FunnelStage[]; byStatus: Partial<Record<LeadStatus, number>>; total: number }> {
  const [row] = await db
    .select({
      total: int(sql`count(*)`),
      qualified: int(
        sql`count(*) filter (where ${leads.status} in ('qualified','building','demo_ready','contacted','replied','won','lost')
          or ${leads.demoRequestedAt} is not null
          or (${leads.status} = 'failed' and ${leads.failedStage} in ('build','outreach')))`,
      ),
      building: int(
        sql`count(*) filter (where ${leads.demoRequestedAt} is not null
          or ${leads.status} in ('building','demo_ready','contacted','replied','won','lost'))`,
      ),
      demoReady: int(
        sql`count(*) filter (where ${leads.demoReadyAt} is not null or ${leads.demoUrl} is not null
          or ${leads.status} in ('demo_ready','contacted','replied','won'))`,
      ),
      contacted: int(
        sql`count(*) filter (where ${leads.contactedAt} is not null or ${leads.status} in ('contacted','replied','won','lost'))`,
      ),
      replied: int(sql`count(*) filter (where ${leads.status} in ('replied','won'))`),
    })
    .from(leads);

  const statusRows = await db
    .select({ status: leads.status, n: int(sql`count(*)`) })
    .from(leads)
    .groupBy(leads.status);
  const byStatus: Partial<Record<LeadStatus, number>> = {};
  for (const r of statusRows) byStatus[r.status] = r.n;
  const cur = (...s: LeadStatus[]) => s.reduce((acc, k) => acc + (byStatus[k] ?? 0), 0);

  const stages: FunnelStage[] = [
    { key: "discovered", label: "Discovered", reached: row?.total ?? 0, current: cur("discovered") },
    { key: "qualified", label: "Qualified", reached: row?.qualified ?? 0, current: cur("qualified") },
    // Products mode builds nothing: no Building stage, and "ready" means ready to pitch.
    ...(products ? [] : [{ key: "building", label: "Building", reached: row?.building ?? 0, current: cur("building") }]),
    { key: "demo_ready", label: products ? "Ready to send" : "Demo ready", reached: row?.demoReady ?? 0, current: cur("demo_ready") },
    { key: "contacted", label: "Contacted", reached: row?.contacted ?? 0, current: cur("contacted") },
    { key: "replied", label: "Replied / won", reached: row?.replied ?? 0, current: cur("replied", "won") },
  ];
  return { stages, byStatus, total: row?.total ?? 0 };
}

export interface TodayStats {
  newLeads: number;
  newLeadsYesterday: number;
  demosBuilt: number;
  demosBuiltYesterday: number;
  messagesSent: number;
  messagesSentYesterday: number;
  dryRunSent: number;
  leadsFailed: number;
  jobErrors: number;
}

export async function getTodayStats(): Promise<TodayStats> {
  // Bound as text and cast: postgres-js cannot serialise a raw Date inside sql``.
  const today = sql`${startOfUtcDay().toISOString()}::timestamptz`;
  const yesterday = sql`${startOfUtcDay(-1).toISOString()}::timestamptz`;

  const [l] = await db
    .select({
      newLeads: int(sql`count(*) filter (where ${leads.createdAt} >= ${today})`),
      newLeadsYesterday: int(sql`count(*) filter (where ${leads.createdAt} >= ${yesterday} and ${leads.createdAt} < ${today})`),
      demosBuilt: int(sql`count(*) filter (where ${leads.demoReadyAt} >= ${today})`),
      demosBuiltYesterday: int(
        sql`count(*) filter (where ${leads.demoReadyAt} >= ${yesterday} and ${leads.demoReadyAt} < ${today})`,
      ),
    })
    .from(leads)
    .where(sql`${leads.createdAt} >= ${yesterday} or ${leads.demoReadyAt} >= ${yesterday}`);

  const sentAt = sql`coalesce(${outreachMessages.sentAt}, ${outreachMessages.createdAt})`;
  const [o] = await db
    .select({
      sent: int(sql`count(*) filter (where ${sentAt} >= ${today})`),
      sentYesterday: int(sql`count(*) filter (where ${sentAt} < ${today})`),
      dryRun: int(sql`count(*) filter (where ${sentAt} >= ${today} and ${outreachMessages.dryRun})`),
    })
    .from(outreachMessages)
    .where(sql`${outreachMessages.status} = 'sent' and ${sentAt} >= ${yesterday}`);

  const [f] = await db
    .select({ n: int(sql`count(*)`) })
    .from(leadEvents)
    .where(sql`${leadEvents.toStatus} = 'failed' and ${leadEvents.createdAt} >= ${today}`);

  const [j] = await db
    .select({ n: int(sql`count(*)`) })
    .from(jobRuns)
    .where(sql`${jobRuns.status} = 'error' and ${jobRuns.startedAt} >= ${today}`);

  return {
    newLeads: l?.newLeads ?? 0,
    newLeadsYesterday: l?.newLeadsYesterday ?? 0,
    demosBuilt: l?.demosBuilt ?? 0,
    demosBuiltYesterday: l?.demosBuiltYesterday ?? 0,
    messagesSent: o?.sent ?? 0,
    messagesSentYesterday: o?.sentYesterday ?? 0,
    dryRunSent: o?.dryRun ?? 0,
    leadsFailed: f?.n ?? 0,
    jobErrors: j?.n ?? 0,
  };
}

export interface DayCount {
  /** YYYY-MM-DD (UTC) */
  day: string;
  leads: number;
  contacted: number;
}

export async function getLeadsPerDay(days = 14): Promise<DayCount[]> {
  const since = startOfUtcDay(-(days - 1));
  const dayExpr = (col: AnyColumn) => sql<string>`to_char((${col} at time zone 'UTC')::date, 'YYYY-MM-DD')`;

  const created = await db
    .select({ day: dayExpr(leads.createdAt), n: int(sql`count(*)`) })
    .from(leads)
    .where(gte(leads.createdAt, since))
    .groupBy(sql`1`);
  const contacted = await db
    .select({ day: dayExpr(leads.contactedAt), n: int(sql`count(*)`) })
    .from(leads)
    .where(gte(leads.contactedAt, since))
    .groupBy(sql`1`);

  const createdMap = new Map(created.map((r) => [r.day, r.n]));
  const contactedMap = new Map(contacted.map((r) => [r.day, r.n]));
  const out: DayCount[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setUTCDate(since.getUTCDate() + i);
    const key = d.toISOString().slice(0, 10);
    out.push({ day: key, leads: createdMap.get(key) ?? 0, contacted: contactedMap.get(key) ?? 0 });
  }
  return out;
}

export async function getRecentActivity(limit = 18) {
  return db
    .select({
      id: leadEvents.id,
      leadId: leadEvents.leadId,
      stage: leadEvents.stage,
      type: leadEvents.type,
      message: leadEvents.message,
      fromStatus: leadEvents.fromStatus,
      toStatus: leadEvents.toStatus,
      createdAt: leadEvents.createdAt,
      businessName: leads.businessName,
      domain: leads.domain,
    })
    .from(leadEvents)
    .innerJoin(leads, eq(leads.id, leadEvents.leadId))
    .orderBy(desc(leadEvents.createdAt), desc(leadEvents.id))
    .limit(limit);
}

export type ActivityItem = Awaited<ReturnType<typeof getRecentActivity>>[number];
