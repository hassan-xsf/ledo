import type { DiscoveryPage, DiscoveryProvider, DiscoverySearch } from "@/lib/discovery/provider";
import { credential, recordUsage } from "./config";
import { searxng } from "./search";

/**
 * Website-lead discovery from plain web search (self-hosted SearXNG): free and unlimited,
 * so it carries the volume once the Maps quotas run out. A result is a business only if it
 * looks like a company homepage, not a directory, a listicle or a deep article.
 * Gives no phone, address or rating: the scrape step reads those from the site.
 * Cursor = 0-based result page as a string; engines run dry after about five pages.
 * "Unlimited" has a catch: SearXNG scrapes Brave/Google/Bing, which suspend it for a while
 * when it asks too fast. Calls are spaced out, and an empty first page counts as an error.
 */

const MIN_GAP_MS = 4000;
let lastCall = 0;

const MAX_PAGE = 4;
// Titles that mean an article or a directory page, not a company.
const NOT_A_BUSINESS = /\b(best|top\s*\d+|\d+\s+best|near me|cost|prices?|pricing|how to|guide|vs\.?|reviews?|ideas|tips|jobs|careers|hiring|salary|franchise|directory|list of)\b/i;
const GENERIC_NAME = /^(home|homepage|welcome|index|main)\b/i;
// A segment made only of trade words ("Landscape Design") says nothing about who the business is.
const TRADE_ONLY = /^(?:(?:landscap\w*|lawn|care|irrigation|sprinkler|tree|service\w*|garden\w*|outdoor|living|area|design|build|installation|maintenance|hardscap\w*|turf|artificial|yard|cleanup|residential|commercial|and|&|the|in|of|for)\b\s*)+$/i;

/** "Fernandez Landscapes | Houston TX Landscaping" -> "Fernandez Landscapes". */
export function businessNameFromTitle(title: string, host = ""): string {
  const parts = title.replace(/(\.\.\.|…)$/, "").split(/\s+[|\-–—·»:]\s+|:\s+/).map((p) => p.trim()).filter(Boolean);
  const name = parts.find((p) => !GENERIC_NAME.test(p) && !TRADE_ONLY.test(p)) ?? "";
  if (name && name.length <= 70) return name;
  // No usable title: fall back to the domain label, if it is short enough to read as a name.
  const label = host.replace(/^www\./, "").split(".")[0] ?? "";
  return label.length >= 4 && label.length <= 30 ? label.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "";
}

// Web search drifts off-trade (florists, radio stations, time.is): keep a result only if it names a home trade.
const TRADE_WORDS = /\b(hvac|heating|heater|heat pumps?|air condition\w*|a\/?c|cooling|furnaces?|boilers?|ducts?|plumb\w*|drains?|sewers?|septic|rooters?|water heaters?|roof\w*|gutters?|shingles?|electric\w*|wiring|generators?|landscap\w*|lawns?|trees?|turf|irrigation|sprinklers?|hardscap\w*|mechanical|refrigeration)\b/i;
const TRADE_IN_HOST = /hvac|heat|cool|air|furnace|plumb|drain|sewer|rooter|roof|gutter|electric|landscap|lawn|tree|turf|irrigat|sprinkler|hardscap|mechanical|comfort|climate/i;

/** True if the title, snippet or domain is about a home-service trade. */
export function looksLikeTrade(title: string, snippet: string, host: string): boolean {
  return TRADE_WORDS.test(`${title} ${snippet}`) || TRADE_IN_HOST.test(host.replace(/^www\./, "").split(".")[0] ?? "");
}

/** Homepage URL if the result looks like a company site, else null. */
export function homepageOf(url: string, title: string): string | null {
  if (NOT_A_BUSINESS.test(title)) return null;
  try {
    const u = new URL(url);
    if (/\.(org|edu|gov|mil)$/i.test(u.hostname)) return null;
    if (u.pathname.split("/").filter(Boolean).length > 1) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export const searxngWebProvider: DiscoveryProvider = {
  name: "searxng_web",
  async unavailableReason() {
    return (await credential("SEARXNG_URL")) ? null : "SEARXNG_URL is not set";
  },
  async search({ query, cursor }: DiscoverySearch): Promise<DiscoveryPage> {
    const page = Number(cursor) || 0;
    const wait = lastCall + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const results = await searxng(query, page);
    if (page === 0 && results.length === 0) throw new Error("SearXNG returned nothing (its engines are probably suspended for too many requests)");
    await recordUsage("searxng", "discovery", { units: results.length, detail: `${query} p${page}` });
    const places = results.flatMap((r) => {
      const host = new URL(r.url).hostname;
      if (!looksLikeTrade(r.title, r.snippet, host)) return [];
      const site = homepageOf(r.url, r.title);
      const name = businessNameFromTitle(r.title, host);
      return site && name ? [{ externalId: site, businessName: name, websiteUrl: site }] : [];
    });
    return { places, nextCursor: results.length > 0 && page < MAX_PAGE ? String(page + 1) : null };
  },
};
