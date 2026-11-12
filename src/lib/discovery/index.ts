import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, leads, type Campaign, type NewLead } from "@/db/schema";
import { isSuppressed, logEvent } from "@/lib/pipeline/leads";
import type { JobOptions, JobResult, PipelineStage } from "@/lib/types";
import { getSetting, nicheNames } from "@/lib/settings";
import { cleanWebsiteUrl } from "./filters";
import { suggestCampaigns } from "./ideas";
import { googlePlacesProvider } from "@/providers/google-places";
import { serpapiMapsProvider, serperMapsProvider } from "@/providers/google-maps";
import { searxngWebProvider } from "@/providers/web-discovery";
import type { DiscoveryProvider } from "./provider";

export { BLOCKED_HOSTS, cleanWebsiteUrl, isBlockedHost } from "./filters";
export { googlePlacesProvider } from "@/providers/google-places";
export type { DiscoveredPlace, DiscoveryPage, DiscoveryProvider, DiscoverySearch } from "./provider";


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
  maxPages: number,
  skipTopPages: number,
): Promise<CampaignStats> {
  const stats: CampaignStats = { seen: 0, inserted: 0, noWebsite: 0, duplicate: 0, suppressed: 0 };
  const query = campaign.query?.trim() || `${campaign.niche} in ${campaign.location}`;
  // Cursors are provider-specific ("serper_maps|2"); another provider's cursor restarts at page 0 (dedup skips known places).
  const [cursorOwner, ...rest] = (campaign.cursor ?? "").split("|");
  // Fresh campaigns start past the top-ranked pages (Places uses opaque tokens, so it starts at page 1).
  const pageCursor = provider.name !== "google_places" && provider.name !== "searxng_web" && skipTopPages > 0 ? String(skipTopPages) : null;
  let cursor: string | null = cursorOwner === provider.name ? rest.join("|") || null : pageCursor;
  let exhausted = false;

  for (let page = 0; page < maxPages && stats.inserted < limit; page++) {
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
    if (!cursor) {
      exhausted = true;
      break;
    }
  }

  await db
    .update(campaigns)
    .set({
      cursor: cursor ? `${provider.name}|${cursor}` : null,
      // Every result page read: re-running would only find duplicates, so retire it.
      ...(exhausted ? { active: false } : {}),
      lastRunAt: new Date(),
      totalFound: sql`${campaigns.totalFound} + ${stats.inserted}`,
    })
    .where(eq(campaigns.id, campaign.id));
  return stats;
}

/** Tried in order; a campaign falls through to the next one on any error (quota, rate limit). Web search has no quota, so it is the last resort. */
const MAPS_ORDER: DiscoveryProvider[] = [serperMapsProvider, serpapiMapsProvider, googlePlacesProvider, searxngWebProvider];

/** Phase 1a: search each active campaign for new businesses with websites. */
export async function runDiscoveryJob(opts: JobOptions = {}): Promise<JobResult> {
  const [cfg, niches] = await Promise.all([getSetting("discovery"), getSetting("niches")]);
  // webFirst: spend no Maps quota; the Maps providers only run when web search fails.
  const PROVIDER_ORDER = cfg.webFirst ? [searxngWebProvider, ...MAPS_ORDER.slice(0, -1)] : MAPS_ORDER;
  const ready = await Promise.all(PROVIDER_ORDER.map(async (p) => !(await p.unavailableReason())));
  const providers = PROVIDER_ORDER.filter((_, i) => ready[i]);
  if (!providers.length) {
    return { processed: 0, succeeded: 0, failed: 0, message: "Discovery skipped: set SEARXNG_URL, SERPER_API_KEY, SERPAPI_KEY or GOOGLE_PLACES_API_KEY" };
  }

  // Only niches the builder has themes for (Settings → Niches).
  const supported = sql`lower(${campaigns.niche}) in (${sql.join(nicheNames(niches, "website").map((n) => sql`${n}`), sql`, `)})`;
  const notes: string[] = [];
  if (!opts.campaignId && cfg.autoCampaigns) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int`.mapWith(Number) }).from(campaigns).where(and(eq(campaigns.active, true), supported));
    if (n < cfg.minActiveCampaigns) notes.push((await suggestCampaigns(cfg.ideasPerBatch)).message);
  }

  const list = await db
    .select()
    .from(campaigns)
    .where(and(opts.campaignId ? eq(campaigns.id, opts.campaignId) : eq(campaigns.active, true), supported))
    .orderBy(campaigns.id);
  if (list.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No active campaigns in a supported niche (Settings → Niches)" };

  let remaining = opts.limit ?? Infinity;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;

  for (const campaign of list) {
    if (remaining <= 0) break;
    const errors: string[] = [];
    for (const provider of providers) {
      try {
        const stats = await discoverForCampaign(campaign, provider, Math.min(campaign.maxLeadsPerRun, remaining), cfg.pagesPerRun, cfg.skipTopPages);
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
