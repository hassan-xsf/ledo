import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, leads, type Campaign, type NewLead } from "@/db/schema";
import { isSuppressed, logEvent } from "@/lib/pipeline/leads";
import type { JobOptions, JobResult, PipelineStage } from "@/lib/types";
import { cleanWebsiteUrl } from "./filters";
import { googlePlacesProvider } from "@/providers/google-places";
import { serpapiMapsProvider, serperMapsProvider } from "@/providers/google-maps";
import type { DiscoveryProvider } from "./provider";

export { BLOCKED_HOSTS, cleanWebsiteUrl, isBlockedHost } from "./filters";
export { googlePlacesProvider } from "@/providers/google-places";
export type { DiscoveredPlace, DiscoveryPage, DiscoveryProvider, DiscoverySearch } from "./provider";

/** Result pages fetched per campaign per run, to cap API spend. */
const MAX_PAGES_PER_RUN = 3;

interface CampaignStats {
  seen: number;
  inserted: number;
  noWebsite: number;
  duplicate: number;
  suppressed: number;
}

type InsertOutcome = "inserted" | "duplicate" | "suppressed";

/** Insert one lead unless its domain is suppressed or already known; logs a 'discovered' event. */
async function insertLead(values: NewLead, stage: PipelineStage): Promise<InsertOutcome> {
  if (await isSuppressed([values.domain])) return "suppressed";
  const [row] = await db
    .insert(leads)
    .values(values)
    .onConflictDoNothing({ target: leads.domain })
    .returning({ id: leads.id });
  if (!row) return "duplicate";
  await logEvent(row.id, stage, "discovered", `Discovered ${values.businessName} (${values.domain})`, {
    source: values.source,
    externalId: values.externalId,
    campaignId: values.campaignId,
  });
  return "inserted";
}

async function discoverForCampaign(
  campaign: Campaign,
  provider: DiscoveryProvider,
  limit: number,
): Promise<CampaignStats> {
  const stats: CampaignStats = { seen: 0, inserted: 0, noWebsite: 0, duplicate: 0, suppressed: 0 };
  const query = campaign.query?.trim() || `${campaign.niche} in ${campaign.location}`;
  // Cursors are provider-specific ("serper_maps|2"); another provider's cursor restarts at page 0 (dedup skips known places).
  const [cursorOwner, ...rest] = (campaign.cursor ?? "").split("|");
  let cursor: string | null = cursorOwner === provider.name ? rest.join("|") || null : null;

  for (let page = 0; page < MAX_PAGES_PER_RUN && stats.inserted < limit; page++) {
    const result = await provider.search({ query, cursor, pageSize: 20 });
    let consumed = true;
    for (const place of result.places) {
      if (stats.inserted >= limit) {
        // Stopped mid-page: keep the cursor so the next run re-reads this page (dedup skips the rest).
        consumed = false;
        break;
      }
      stats.seen++;
      const site = cleanWebsiteUrl(place.websiteUrl);
      if (!site || !place.businessName) {
        stats.noWebsite++;
        continue;
      }
      const outcome = await insertLead(
        {
          campaignId: campaign.id,
          businessName: place.businessName,
          websiteUrl: site.url,
          domain: site.domain,
          phone: place.phone ?? null,
          address: place.address ?? null,
          niche: campaign.niche,
          source: provider.name,
          externalId: place.externalId,
          rating: place.rating ?? null,
          reviewCount: place.reviewCount ?? null,
          status: "discovered",
        },
        "discovery",
      );
      if (outcome === "inserted") stats.inserted++;
      else if (outcome === "duplicate") stats.duplicate++;
      else stats.suppressed++;
    }
    if (!consumed) break;
    cursor = result.nextCursor;
    if (!cursor) break;
  }

  await db
    .update(campaigns)
    .set({
      cursor: cursor ? `${provider.name}|${cursor}` : null,
      lastRunAt: new Date(),
      totalFound: sql`${campaigns.totalFound} + ${stats.inserted}`,
    })
    .where(eq(campaigns.id, campaign.id));
  return stats;
}

/** Tried in order; a campaign falls through to the next one on any error (quota, rate limit). */
const PROVIDER_ORDER: DiscoveryProvider[] = [serperMapsProvider, serpapiMapsProvider, googlePlacesProvider];

/** Phase 1a: search each active campaign for new businesses with websites. */
export async function runDiscoveryJob(opts: JobOptions = {}): Promise<JobResult> {
  const ready = await Promise.all(PROVIDER_ORDER.map(async (p) => !(await p.unavailableReason())));
  const providers = PROVIDER_ORDER.filter((_, i) => ready[i]);
  if (!providers.length) {
    return { processed: 0, succeeded: 0, failed: 0, message: "Discovery skipped: set SERPER_API_KEY, SERPAPI_KEY or GOOGLE_PLACES_API_KEY" };
  }

  const list = await db
    .select()
    .from(campaigns)
    .where(opts.campaignId ? eq(campaigns.id, opts.campaignId) : eq(campaigns.active, true))
    .orderBy(campaigns.id);
  if (list.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No active campaigns" };

  let remaining = opts.limit ?? Infinity;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  const notes: string[] = [];

  for (const campaign of list) {
    if (remaining <= 0) break;
    const errors: string[] = [];
    for (const provider of providers) {
      try {
        const stats = await discoverForCampaign(campaign, provider, Math.min(campaign.maxLeadsPerRun, remaining));
        processed += stats.seen;
        succeeded += stats.inserted;
        remaining -= stats.inserted;
        notes.push(
          `${campaign.name} (${provider.name}): ${stats.inserted} new, ${stats.duplicate} known, ${stats.noWebsite} no/unusable website` +
            (stats.suppressed ? `, ${stats.suppressed} suppressed` : ""),
        );
        errors.length = 0;
        break;
      } catch (err) {
        errors.push(`${provider.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (errors.length) {
      failed++;
      notes.push(`${campaign.name}: ${errors.join("; ")}`);
    }
  }

  return { processed, succeeded, failed, message: notes.join("; ") };
}

export interface ImportRow {
  businessName: string;
  websiteUrl: string;
  phone?: string | null;
  address?: string | null;
  niche?: string | null;
  campaignId?: number | null;
}

/** Manual / CSV import from the dashboard. Rows without a usable website are skipped. */
export async function importLeads(rows: ImportRow[]): Promise<{ inserted: number; skipped: number }> {
  const campaignIds = [...new Set(rows.map((r) => r.campaignId).filter((id): id is number => !!id))];
  const niches = new Map<number, string>();
  if (campaignIds.length) {
    const found = await db
      .select({ id: campaigns.id, niche: campaigns.niche })
      .from(campaigns)
      .where(inArray(campaigns.id, campaignIds));
    for (const c of found) niches.set(c.id, c.niche);
  }

  let inserted = 0;
  let skipped = 0;
  for (const row of rows) {
    const businessName = row.businessName?.trim();
    const site = cleanWebsiteUrl(row.websiteUrl);
    const campaignId = row.campaignId && niches.has(row.campaignId) ? row.campaignId : null;
    if (!businessName || !site) {
      skipped++;
      continue;
    }
    const outcome = await insertLead(
      {
        campaignId,
        businessName,
        websiteUrl: site.url,
        domain: site.domain,
        phone: row.phone?.trim() || null,
        address: row.address?.trim() || null,
        niche: row.niche?.trim() || (campaignId ? niches.get(campaignId) : null) || null,
        source: "manual",
        status: "discovered",
      },
      "manual",
    );
    if (outcome === "inserted") inserted++;
    else skipped++;
  }
  return { inserted, skipped };
}
