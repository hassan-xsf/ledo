import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { leads, outreachMessages, suppressions } from "@/db/schema";
import { CONTACT_METHODS, OUTREACH_STATUSES, type ContactMethod, type OutreachStatus } from "@/lib/types";

export const OUTREACH_PAGE_SIZE = 50;

export interface OutreachFilters {
  channel?: ContactMethod;
  status?: OutreachStatus;
  dryRun?: "yes" | "no";
  q?: string;
  page: number;
}

type SearchParams = Record<string, string | string[] | undefined>;
const one = (sp: SearchParams, k: string) => (Array.isArray(sp[k]) ? sp[k]?.[0] : sp[k]) as string | undefined;

export function parseOutreachFilters(sp: SearchParams): OutreachFilters {
  const channel = one(sp, "channel");
  const status = one(sp, "status");
  const dry = one(sp, "dry");
  return {
    channel: (CONTACT_METHODS as readonly string[]).includes(channel ?? "") ? (channel as ContactMethod) : undefined,
    status: (OUTREACH_STATUSES as readonly string[]).includes(status ?? "") ? (status as OutreachStatus) : undefined,
    dryRun: dry === "yes" || dry === "no" ? dry : undefined,
    q: one(sp, "q")?.trim() || undefined,
    page: Math.max(1, Number.parseInt(one(sp, "page") ?? "1", 10) || 1),
  };
}

function buildWhere(f: OutreachFilters, includeStatus = true): SQL | undefined {
  const conds: SQL[] = [];
  if (f.channel) conds.push(eq(outreachMessages.channel, f.channel));
  if (includeStatus && f.status) conds.push(eq(outreachMessages.status, f.status));
  if (f.dryRun) conds.push(eq(outreachMessages.dryRun, f.dryRun === "yes"));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(
      or(
        ilike(leads.businessName, like),
        ilike(leads.domain, like),
        ilike(outreachMessages.recipient, like),
        ilike(outreachMessages.subject, like),
      )!,
    );
  }
  return conds.length ? and(...conds) : undefined;
}

export async function listOutreach(f: OutreachFilters) {
  const where = buildWhere(f);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: outreachMessages.id,
        leadId: outreachMessages.leadId,
        channel: outreachMessages.channel,
        status: outreachMessages.status,
        recipient: outreachMessages.recipient,
        subject: outreachMessages.subject,
        body: outreachMessages.body,
        dryRun: outreachMessages.dryRun,
        generatedBy: outreachMessages.generatedBy,
        error: outreachMessages.error,
        screenshotPath: outreachMessages.screenshotPath,
        sentAt: outreachMessages.sentAt,
        createdAt: outreachMessages.createdAt,
        businessName: leads.businessName,
        domain: leads.domain,
        leadStatus: leads.status,
      })
      .from(outreachMessages)
      .innerJoin(leads, eq(leads.id, outreachMessages.leadId))
      .where(where)
      .orderBy(desc(outreachMessages.createdAt), desc(outreachMessages.id))
      .limit(OUTREACH_PAGE_SIZE)
      .offset((f.page - 1) * OUTREACH_PAGE_SIZE),
    db
      .select({ total: sql<number>`count(*)::int`.mapWith(Number) })
      .from(outreachMessages)
      .innerJoin(leads, eq(leads.id, outreachMessages.leadId))
      .where(where),
  ]);
  return { rows, total };
}

export async function outreachStatusCounts(f: OutreachFilters) {
  const rows = await db
    .select({ status: outreachMessages.status, n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(outreachMessages)
    .innerJoin(leads, eq(leads.id, outreachMessages.leadId))
    .where(buildWhere(f, false))
    .groupBy(outreachMessages.status);
  const out: { all: number } & Partial<Record<OutreachStatus, number>> = { all: 0 };
  for (const r of rows) {
    out[r.status] = r.n;
    out.all += r.n;
  }
  return out;
}

/** Messages sent since 00:00 UTC, which is what dailyOutreachCap limits. */
export async function outreachToday() {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const at = sql`coalesce(${outreachMessages.sentAt}, ${outreachMessages.createdAt})`;
  const [row] = await db
    .select({
      sent: sql<number>`(count(*) filter (where ${outreachMessages.status} = 'sent'))::int`.mapWith(Number),
      dryRun: sql<number>`(count(*) filter (where ${outreachMessages.status} = 'sent' and ${outreachMessages.dryRun}))::int`.mapWith(Number),
      failed: sql<number>`(count(*) filter (where ${outreachMessages.status} = 'failed'))::int`.mapWith(Number),
      forms: sql<number>`(count(*) filter (where ${outreachMessages.status} = 'sent' and ${outreachMessages.channel} = 'form'))::int`.mapWith(Number),
      emails: sql<number>`(count(*) filter (where ${outreachMessages.status} = 'sent' and ${outreachMessages.channel} = 'email'))::int`.mapWith(Number),
    })
    .from(outreachMessages)
    .where(sql`${at} >= ${today.toISOString()}::timestamptz`);
  return row ?? { sent: 0, dryRun: 0, failed: 0, forms: 0, emails: 0 };
}

export async function listSuppressions() {
  return db.select().from(suppressions).orderBy(desc(suppressions.createdAt));
}
