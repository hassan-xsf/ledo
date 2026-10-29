import { and, count, desc, eq, ilike, inArray, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, leads, type NewLead } from "@/db/schema";
import { logEvent, normalizeDomain } from "@/lib/pipeline/leads";
import { LEAD_STATUSES, type LeadStatus } from "@/lib/types";
import { requireApiAuth } from "../_lib/auth";
import { errorMessage, jsonError, parsePositiveInt } from "../_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PAGE = 200;
const MAX_CREATE = 500;

/** Escape LIKE wildcards so `q` is matched literally. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
}

/**
 * GET /api/leads?status=a,b&campaignId=&q=&limit=50&offset=0
 * Newest first. `q` matches business name, domain or primary email.
 */
export async function GET(req: Request): Promise<Response> {
  const denied = requireApiAuth(req);
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const where: SQL[] = [];

  const statusParam = params.get("status");
  if (statusParam) {
    const statuses = statusParam.split(",").map((s) => s.trim()).filter(Boolean);
    const bad = statuses.filter((s) => !(LEAD_STATUSES as readonly string[]).includes(s));
    if (bad.length) return jsonError(400, `Unknown status: ${bad.join(", ")}`, { statuses: LEAD_STATUSES });
    where.push(inArray(leads.status, statuses as LeadStatus[]));
  }

  const campaignId = parsePositiveInt(params.get("campaignId"));
  if (campaignId === null) return jsonError(400, `"campaignId" must be a positive integer`);
  if (campaignId) where.push(eq(leads.campaignId, campaignId));

  const q = params.get("q")?.trim();
  if (q) {
    const pattern = likePattern(q);
    where.push(or(ilike(leads.businessName, pattern), ilike(leads.domain, pattern), ilike(leads.primaryEmail, pattern))!);
  }

  const limit = parsePositiveInt(params.get("limit"));
  const offsetRaw = params.get("offset");
  const offset = !offsetRaw || offsetRaw === "0" ? 0 : parsePositiveInt(offsetRaw);
  if (limit === null || offset === null || offset === undefined) {
    return jsonError(400, `"limit" and "offset" must be non-negative integers`);
  }
  const pageSize = Math.min(limit ?? 50, MAX_PAGE);
  const filter = where.length ? and(...where) : undefined;

  try {
    const [rows, [{ total }]] = await Promise.all([
      db.select().from(leads).where(filter).orderBy(desc(leads.createdAt), desc(leads.id)).limit(pageSize).offset(offset),
      db.select({ total: count() }).from(leads).where(filter),
    ]);
    return Response.json({ ok: true, total, limit: pageSize, offset, leads: rows });
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}

const optionalText = z.string().trim().max(2000).optional();

const leadInput = z.object({
  businessName: z.string().trim().min(1).max(300),
  websiteUrl: z.string().trim().min(1).max(2000),
  campaignId: z.number().int().positive().optional(),
  phone: optionalText,
  address: optionalText,
  niche: optionalText,
  notes: z.string().trim().max(10_000).optional(),
  emails: z.array(z.email().toLowerCase()).max(50).optional(),
  primaryEmail: z.email().toLowerCase().optional(),
});
type LeadInput = z.infer<typeof leadInput>;

/** Accepts one lead, an array of leads, or `{ leads: [...] }`. */
const createBody = z.union([
  z.array(leadInput).min(1).max(MAX_CREATE),
  z.object({ leads: z.array(leadInput).min(1).max(MAX_CREATE) }).transform((b) => b.leads),
  leadInput.transform((l) => [l]),
]);

interface Skipped {
  index: number;
  websiteUrl: string;
  reason: string;
}

function toRow(input: LeadInput, domain: string): NewLead {
  const emails = [...new Set([...(input.primaryEmail ? [input.primaryEmail] : []), ...(input.emails ?? [])])];
  return {
    campaignId: input.campaignId,
    businessName: input.businessName,
    websiteUrl: /^https?:\/\//i.test(input.websiteUrl) ? input.websiteUrl : `https://${input.websiteUrl}`,
    domain,
    phone: input.phone,
    address: input.address,
    niche: input.niche,
    notes: input.notes,
    source: "manual",
    emails,
    primaryEmail: emails[0] ?? null,
  };
}

/** Ids of the given campaigns that exist. */
async function existingCampaignIds(inputs: LeadInput[]): Promise<Set<number>> {
  const ids = [...new Set(inputs.flatMap((l) => (l.campaignId ? [l.campaignId] : [])))];
  if (!ids.length) return new Set();
  const rows = await db.select({ id: campaigns.id }).from(campaigns).where(inArray(campaigns.id, ids));
  return new Set(rows.map((c) => c.id));
}

/**
 * POST /api/leads — add leads by hand. Each lead starts as `discovered`, so
 * the scrape job picks it up next. Leads whose domain already exists (or
 * repeats within the request) are skipped, not updated.
 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireApiAuth(req);
  if (denied) return denied;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError(400, "Body must be JSON");
  }
  const parsed = createBody.safeParse(raw);
  if (!parsed.success) return jsonError(400, "Invalid payload", { issues: z.treeifyError(parsed.error) });
  const inputs = parsed.data;

  try {
    const knownCampaigns = await existingCampaignIds(inputs);
    const skipped: Skipped[] = [];
    const candidates: { index: number; row: NewLead }[] = [];
    const seen = new Set<string>();

    inputs.forEach((input, index) => {
      const skip = (reason: string) => void skipped.push({ index, websiteUrl: input.websiteUrl, reason });
      const domain = normalizeDomain(input.websiteUrl);
      if (!domain || !domain.includes(".")) return skip("invalid website URL");
      if (seen.has(domain)) return skip("duplicate domain in request");
      if (input.campaignId && !knownCampaigns.has(input.campaignId)) return skip(`unknown campaign ${input.campaignId}`);
      seen.add(domain);
      candidates.push({ index, row: toRow(input, domain) });
    });

    const inserted = candidates.length
      ? await db
          .insert(leads)
          .values(candidates.map((c) => c.row))
          .onConflictDoNothing({ target: leads.domain })
          .returning({ id: leads.id, domain: leads.domain, businessName: leads.businessName })
      : [];

    const insertedDomains = new Set(inserted.map((l) => l.domain));
    for (const c of candidates) {
      if (!insertedDomains.has(c.row.domain)) {
        skipped.push({ index: c.index, websiteUrl: c.row.websiteUrl, reason: "domain already exists" });
      }
    }
    for (const lead of inserted) {
      await logEvent(lead.id, "manual", "discovered", `Added manually via API (${lead.domain})`);
    }

    skipped.sort((a, b) => a.index - b.index);
    return Response.json({ ok: true, created: inserted, skipped }, { status: inserted.length ? 201 : 200 });
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
