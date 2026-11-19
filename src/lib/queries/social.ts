import { and, asc, desc, eq, gt, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { socialEvents, socialLeads, socialMessages, socialSources, type SocialLead } from "@/db/schema";
import { startOfDayUtc } from "@/providers/config";
import { SOCIAL_STATUSES, type SocialStatus } from "@/lib/types";

export type QueueTab = "send" | "followups" | "waiting" | "replied";
export const QUEUE_LIMIT = 25;
export const SOCIAL_PAGE_SIZE = 50;

/** Rows nobody else is working: unclaimed, claimed by me, or the claim expired. */
function visibleTo(user: string, claimMinutes: number): SQL {
  return or(
    isNull(socialLeads.claimedBy),
    eq(socialLeads.claimedBy, user),
    lte(socialLeads.claimedAt, sql`now() - make_interval(mins => ${claimMinutes})`),
  )!;
}

/** "To send" hides a platform once `dailyCap` of its leads were first contacted today (40 Instagram + 40 Facebook). */
function tabWhere(tab: QueueTab, dailyCap = Infinity): SQL {
  if (tab === "send") {
    if (!Number.isFinite(dailyCap)) return eq(socialLeads.status, "ready");
    return and(
      eq(socialLeads.status, "ready"),
      sql`(select count(*) from social_leads s2 where s2.platform = ${socialLeads.platform} and s2.contacted_at >= ${startOfDayUtc().toISOString()}::timestamptz) < ${dailyCap}`,
    )!;
  }
  // Opened the demo after our message (viewFollowUp "due"): a follow-up now, whatever followUpAt says.
  const viewed = eq(socialLeads.viewFollowUp, "due");
  if (tab === "followups") return and(eq(socialLeads.status, "contacted"), or(lte(socialLeads.followUpAt, sql`now()`), viewed))!;
  if (tab === "waiting") {
    return and(eq(socialLeads.status, "contacted"), or(isNull(socialLeads.followUpAt), gt(socialLeads.followUpAt, sql`now()`)), sql`${socialLeads.viewFollowUp} is distinct from 'due'`)!;
  }
  return eq(socialLeads.status, "replied");
}

export async function queueCounts(user: string, claimMinutes: number, dailyCap: number) {
  const count = (where: SQL) => db.select({ n: sql<number>`count(*)::int`.mapWith(Number) }).from(socialLeads).where(where).then((r) => r[0]?.n ?? 0);
  const [send, followups, waiting, replied, claimedByOthers] = await Promise.all([
    count(tabWhere("send", dailyCap)),
    count(tabWhere("followups")),
    count(tabWhere("waiting")),
    count(tabWhere("replied")),
    count(and(inArray(socialLeads.status, ["ready", "contacted"]), sql`not (${visibleTo(user, claimMinutes)})`)!),
  ]);
  return { send, followups, waiting, replied, claimedByOthers };
}

export async function listQueue(tab: QueueTab, user: string, claimMinutes: number, dailyCap: number): Promise<SocialLead[]> {
  const where = tab === "replied" || tab === "waiting" ? tabWhere(tab) : and(tabWhere(tab, dailyCap), visibleTo(user, claimMinutes));
  const order =
    tab === "send"
      ? [sql`${socialLeads.painScore} desc nulls last`, asc(socialLeads.qualifiedAt)]
      : tab === "followups"
        ? [sql`${socialLeads.viewFollowUp} = 'due' desc nulls last`, asc(socialLeads.followUpAt)]
        : tab === "waiting"
          ? [desc(socialLeads.contactedAt)]
          : [desc(socialLeads.repliedAt)];
  return db.select().from(socialLeads).where(where).orderBy(...order).limit(QUEUE_LIMIT);
}

/** Leads first contacted since 00:00 UTC, per platform (the daily cap counts these). */
export async function contactedTodayByPlatform(): Promise<Record<"instagram" | "facebook", number>> {
  const rows = await db
    .select({ platform: socialLeads.platform, n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(socialLeads)
    .where(gte(socialLeads.contactedAt, startOfDayUtc()))
    .groupBy(socialLeads.platform);
  const out = { instagram: 0, facebook: 0 };
  for (const r of rows) out[r.platform] = r.n;
  return out;
}

/** Messages sent since 00:00 UTC, overall and by `user`. */
export async function sentToday(user: string) {
  const [row] = await db
    .select({
      all: sql<number>`count(*)::int`.mapWith(Number),
      mine: sql<number>`(count(*) filter (where ${socialMessages.actor} = ${user}))::int`.mapWith(Number),
    })
    .from(socialMessages)
    .where(and(eq(socialMessages.direction, "out"), gte(socialMessages.createdAt, startOfDayUtc())));
  return row ?? { all: 0, mine: 0 };
}

/** Latest message per lead in one direction (their reply, or what we last sent). */
export async function lastMessages(ids: number[], direction: "in" | "out"): Promise<Map<number, { body: string; category: string | null; actor: string | null }>> {
  if (!ids.length) return new Map();
  const rows = await db
    .selectDistinctOn([socialMessages.leadId], {
      leadId: socialMessages.leadId,
      body: socialMessages.body,
      category: socialMessages.replyCategory,
      actor: socialMessages.actor,
    })
    .from(socialMessages)
    .where(and(inArray(socialMessages.leadId, ids), eq(socialMessages.direction, direction)))
    .orderBy(socialMessages.leadId, desc(socialMessages.createdAt));
  return new Map(rows.map((r) => [r.leadId, r]));
}

// ── All leads table ─────────────────────────────────────────────────────────

export interface SocialFilters {
  status?: SocialStatus;
  source?: number;
  q?: string;
  page: number;
}

type SearchParams = Record<string, string | string[] | undefined>;
const one = (sp: SearchParams, k: string) => (Array.isArray(sp[k]) ? sp[k]?.[0] : sp[k]) as string | undefined;

export function parseSocialFilters(sp: SearchParams): SocialFilters {
  const status = one(sp, "status");
  const source = Number.parseInt(one(sp, "source") ?? "", 10);
  return {
    status: (SOCIAL_STATUSES as readonly string[]).includes(status ?? "") ? (status as SocialStatus) : undefined,
    source: Number.isInteger(source) && source > 0 ? source : undefined,
    q: one(sp, "q")?.trim() || undefined,
    page: Math.max(1, Number.parseInt(one(sp, "page") ?? "1", 10) || 1),
  };
}

function filterWhere(f: SocialFilters, withStatus = true): SQL | undefined {
  const conds: SQL[] = [];
  if (withStatus && f.status) conds.push(eq(socialLeads.status, f.status));
  if (f.source) conds.push(eq(socialLeads.sourceId, f.source));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(or(ilike(socialLeads.handle, like), ilike(socialLeads.displayName, like), ilike(socialLeads.bio, like))!);
  }
  return conds.length ? and(...conds) : undefined;
}

export async function listSocialLeads(f: SocialFilters) {
  const where = filterWhere(f);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({ lead: socialLeads, sourceName: socialSources.name })
      .from(socialLeads)
      .leftJoin(socialSources, eq(socialSources.id, socialLeads.sourceId))
      .where(where)
      .orderBy(desc(socialLeads.updatedAt), desc(socialLeads.id))
      .limit(SOCIAL_PAGE_SIZE)
      .offset((f.page - 1) * SOCIAL_PAGE_SIZE),
    db.select({ total: sql<number>`count(*)::int`.mapWith(Number) }).from(socialLeads).where(where),
  ]);
  return { rows, total };
}

export async function socialStatusCounts(f: SocialFilters) {
  const rows = await db
    .select({ status: socialLeads.status, n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(socialLeads)
    .where(filterWhere(f, false))
    .groupBy(socialLeads.status);
  const out: { all: number } & Partial<Record<SocialStatus, number>> = { all: 0 };
  for (const r of rows) {
    out[r.status] = r.n;
    out.all += r.n;
  }
  return out;
}

/** Recent timeline entries for the given leads (newest first, a few each). */
export async function recentEvents(ids: number[], perLead = 6) {
  if (!ids.length) return new Map<number, (typeof socialEvents.$inferSelect)[]>();
  const rows = await db
    .select()
    .from(socialEvents)
    .where(inArray(socialEvents.leadId, ids))
    .orderBy(desc(socialEvents.createdAt))
    .limit(ids.length * perLead * 2);
  const out = new Map<number, (typeof socialEvents.$inferSelect)[]>();
  for (const e of rows) {
    const list = out.get(e.leadId) ?? [];
    if (list.length < perLead) list.push(e);
    out.set(e.leadId, list);
  }
  return out;
}

export async function listSocialSources() {
  const [sources, counts] = await Promise.all([
    db.select().from(socialSources).orderBy(socialSources.id),
    db
      .select({ sourceId: socialLeads.sourceId, status: socialLeads.status, n: sql<number>`count(*)::int`.mapWith(Number) })
      .from(socialLeads)
      .groupBy(socialLeads.sourceId, socialLeads.status),
  ]);
  return sources.map((s) => {
    const mine = counts.filter((c) => c.sourceId === s.id);
    const by = (st: SocialStatus[]) => mine.filter((c) => st.includes(c.status)).reduce((a, c) => a + c.n, 0);
    return {
      ...s,
      leads: mine.reduce((a, c) => a + c.n, 0),
      qualified: by(["qualified", "building", "demo_ready", "ready", "contacted", "replied", "won", "lost"]),
      rejected: by(["rejected", "skipped"]),
      contacted: by(["contacted", "replied", "won", "lost"]),
    };
  });
}
