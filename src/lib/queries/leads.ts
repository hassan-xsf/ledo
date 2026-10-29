import { and, asc, desc, eq, ilike, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, leadEvents, leads, outreachMessages } from "@/db/schema";
import { LEAD_STATUSES, type LeadStatus } from "@/lib/types";

export const LEADS_PAGE_SIZE = 50;

export const LEAD_SORTS = ["updated", "created", "name", "status", "attempts", "campaign"] as const;
export type LeadSort = (typeof LEAD_SORTS)[number];

export const LEAD_HAS_FILTERS = ["email", "form", "both", "none", "captcha", "error"] as const;
export type LeadHasFilter = (typeof LEAD_HAS_FILTERS)[number];

export interface LeadFilters {
  status?: LeadStatus;
  campaignId?: number;
  q?: string;
  has?: LeadHasFilter;
  sort: LeadSort;
  dir: "asc" | "desc";
  page: number;
}

type SearchParams = Record<string, string | string[] | undefined>;
const one = (sp: SearchParams, k: string) => (Array.isArray(sp[k]) ? sp[k]?.[0] : sp[k]) as string | undefined;

export function parseLeadFilters(sp: SearchParams): LeadFilters {
  const status = one(sp, "status");
  const has = one(sp, "has");
  const sort = one(sp, "sort");
  const campaignId = Number.parseInt(one(sp, "campaign") ?? "", 10);
  return {
    status: (LEAD_STATUSES as readonly string[]).includes(status ?? "") ? (status as LeadStatus) : undefined,
    campaignId: Number.isFinite(campaignId) && campaignId > 0 ? campaignId : undefined,
    q: one(sp, "q")?.trim() || undefined,
    has: (LEAD_HAS_FILTERS as readonly string[]).includes(has ?? "") ? (has as LeadHasFilter) : undefined,
    sort: (LEAD_SORTS as readonly string[]).includes(sort ?? "") ? (sort as LeadSort) : "updated",
    dir: one(sp, "dir") === "asc" ? "asc" : "desc",
    page: Math.max(1, Number.parseInt(one(sp, "page") ?? "1", 10) || 1),
  };
}

/** The filters as URL params (without page), for links that keep the current view. */
export function leadFilterParams(f: LeadFilters): Record<string, string | undefined> {
  return {
    status: f.status,
    campaign: f.campaignId ? String(f.campaignId) : undefined,
    q: f.q,
    has: f.has,
    sort: f.sort === "updated" ? undefined : f.sort,
    dir: f.dir === "desc" ? undefined : f.dir,
  };
}

const hasEmail = sql`(${leads.primaryEmail} is not null or jsonb_array_length(${leads.emails}) > 0)`;
const hasForm = sql`(${leads.contactForm} is not null and ${leads.contactForm} <> 'null'::jsonb)`;
const hasCaptcha = sql`coalesce((${leads.contactForm} ->> 'hasCaptcha')::boolean, false)`;

function buildWhere(f: LeadFilters, includeStatus = true): SQL | undefined {
  const conds: SQL[] = [];
  if (includeStatus && f.status) conds.push(eq(leads.status, f.status));
  if (f.campaignId) conds.push(eq(leads.campaignId, f.campaignId));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(
      or(
        ilike(leads.businessName, like),
        ilike(leads.domain, like),
        ilike(leads.primaryEmail, like),
        sql`${leads.emails}::text ilike ${like}`,
      )!,
    );
  }
  switch (f.has) {
    case "email":
      conds.push(hasEmail);
      break;
    case "form":
      conds.push(hasForm);
      break;
    case "both":
      conds.push(sql`${hasEmail} and ${hasForm}`);
      break;
    case "none":
      conds.push(sql`not ${hasEmail} and not ${hasForm}`);
      break;
    case "captcha":
      conds.push(sql`${hasForm} and ${hasCaptcha}`);
      break;
    case "error":
      conds.push(isNotNull(leads.lastError));
      break;
  }
  return conds.length ? and(...conds) : undefined;
}

function orderBy(f: LeadFilters): SQL[] {
  const d = f.dir === "asc" ? asc : desc;
  switch (f.sort) {
    case "created":
      return [d(leads.createdAt), d(leads.id)];
    case "name":
      return [d(sql`lower(${leads.businessName})`), d(leads.id)];
    case "status":
      return [d(leads.status), desc(leads.updatedAt)];
    case "attempts":
      return [d(leads.attempts), desc(leads.updatedAt)];
    case "campaign":
      return [d(campaigns.name), desc(leads.updatedAt)];
    default:
      return [d(leads.updatedAt), d(leads.id)];
  }
}

const rowSelection = {
  id: leads.id,
  businessName: leads.businessName,
  websiteUrl: leads.websiteUrl,
  domain: leads.domain,
  status: leads.status,
  failedStage: leads.failedStage,
  campaignId: leads.campaignId,
  campaignName: campaigns.name,
  niche: leads.niche,
  phone: leads.phone,
  primaryEmail: leads.primaryEmail,
  emailCount: sql<number>`jsonb_array_length(${leads.emails})`.mapWith(Number),
  hasForm: sql<boolean>`${hasForm}`.mapWith(Boolean),
  hasCaptcha: sql<boolean>`${hasCaptcha}`.mapWith(Boolean),
  demoUrl: leads.demoUrl,
  contactMethod: leads.contactMethod,
  attempts: leads.attempts,
  lastError: leads.lastError,
  nextAttemptAt: leads.nextAttemptAt,
  contactedAt: leads.contactedAt,
  createdAt: leads.createdAt,
  updatedAt: leads.updatedAt,
};

export async function listLeads(f: LeadFilters) {
  const where = buildWhere(f);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select(rowSelection)
      .from(leads)
      .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
      .where(where)
      .orderBy(...orderBy(f))
      .limit(LEADS_PAGE_SIZE)
      .offset((f.page - 1) * LEADS_PAGE_SIZE),
    db.select({ total: sql<number>`count(*)::int`.mapWith(Number) }).from(leads).where(where),
  ]);
  return { rows, total };
}

export type LeadRow = Awaited<ReturnType<typeof listLeads>>["rows"][number];

/** Per-status counts under the current non-status filters (for the tabs). */
export async function leadStatusCounts(f: LeadFilters): Promise<{ all: number } & Partial<Record<LeadStatus, number>>> {
  const rows = await db
    .select({ status: leads.status, n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(leads)
    .where(buildWhere(f, false))
    .groupBy(leads.status);
  const out: { all: number } & Partial<Record<LeadStatus, number>> = { all: 0 };
  for (const r of rows) {
    out[r.status] = r.n;
    out.all += r.n;
  }
  return out;
}

/** Everything matching the filters (no pagination) for CSV export. */
export async function exportLeads(f: LeadFilters, max = 50_000) {
  return db
    .select({
      ...rowSelection,
      emails: leads.emails,
      address: leads.address,
      demoSlug: leads.demoSlug,
      notes: leads.notes,
      scrapedAt: leads.scrapedAt,
      demoReadyAt: leads.demoReadyAt,
      contactFormUrl: sql<string | null>`${leads.contactForm} ->> 'pageUrl'`,
    })
    .from(leads)
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .where(buildWhere(f))
    .orderBy(...orderBy(f))
    .limit(max);
}

export async function getLeadDetail(id: number) {
  const [row] = await db
    .select({ lead: leads, campaign: campaigns })
    .from(leads)
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .where(eq(leads.id, id));
  if (!row) return null;
  const [events, messages] = await Promise.all([
    db
      .select()
      .from(leadEvents)
      .where(eq(leadEvents.leadId, id))
      .orderBy(desc(leadEvents.createdAt), desc(leadEvents.id)),
    db
      .select()
      .from(outreachMessages)
      .where(eq(outreachMessages.leadId, id))
      .orderBy(desc(outreachMessages.createdAt)),
  ]);
  return { lead: row.lead, campaign: row.campaign, events, messages };
}

export type LeadDetail = NonNullable<Awaited<ReturnType<typeof getLeadDetail>>>;
