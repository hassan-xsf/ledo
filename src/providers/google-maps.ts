import type { DiscoveryPage, DiscoveryProvider, DiscoverySearch } from "@/lib/discovery/provider";
import { getSetting } from "@/lib/settings";
import { credential, pacedAllowance, ProviderLimitError, recordUsage, usageSince } from "./config";
import { serperPost } from "./serper";
import { overLimit } from "./search";

/**
 * Google Maps results without a Google Cloud card, for website-lead campaigns.
 * Discovery tries Serper first, SerpAPI second, Google Places (New) last.
 * Calls count toward the same monthly limits as their web searches.
 * Cursor = 0-based page number as a string.
 */

async function guard(id: "serper" | "serpapi") {
  const p = await getSetting("providers");
  const limited = await overLimit(id, p);
  if (limited) throw new ProviderLimitError(limited);
  // Spread Serper over the whole month instead of burning it in the first days.
  if (id === "serper" && (await usageSince("serper")).calls >= pacedAllowance(p.searchMonthlyLimit)) {
    throw new ProviderLimitError(`serper: paced to ${pacedAllowance(p.searchMonthlyLimit)} of ${p.searchMonthlyLimit} calls so far this month`);
  }
}

interface SerperPlace {
  title?: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
  rating?: number;
  ratingCount?: number;
  cid?: string;
  placeId?: string;
}

export const serperMapsProvider: DiscoveryProvider = {
  name: "serper_maps",
  async unavailableReason() {
    return (await credential("SERPER_API_KEY")) ? null : "SERPER_API_KEY is not set";
  },
  async search({ query, cursor }: DiscoverySearch): Promise<DiscoveryPage> {
    await guard("serper");
    const page = Number(cursor) || 0;
    const { res, json } = await serperPost("places", { q: query, page: page + 1 });
    const body = json as { message?: string; places?: SerperPlace[] };
    await recordUsage("serper", "maps", { units: body.places?.length ?? 0, ok: res.ok, detail: `${query} p${page}` });
    if (!res.ok || (body.message && !body.places)) throw new Error(`Serper Maps ${res.status}: ${body.message ?? "error"}`);
    const places = body.places ?? [];
    return {
      places: places.map((p) => ({
        externalId: p.placeId ?? p.cid ?? `${p.title}-${p.address}`,
        businessName: p.title ?? "",
        websiteUrl: p.website,
        phone: p.phoneNumber,
        address: p.address,
        rating: p.rating,
        reviewCount: p.ratingCount,
      })),
      nextCursor: places.length >= 10 && page < 9 ? String(page + 1) : null,
    };
  },
};

interface SerpLocal {
  title?: string;
  place_id?: string;
  data_id?: string;
  address?: string;
  phone?: string;
  website?: string;
  rating?: number;
  reviews?: number;
}

export const serpapiMapsProvider: DiscoveryProvider = {
  name: "serpapi_maps",
  async unavailableReason() {
    return (await credential("SERPAPI_KEY")) ? null : "SERPAPI_KEY is not set";
  },
  async search({ query, cursor }: DiscoverySearch): Promise<DiscoveryPage> {
    await guard("serpapi");
    const page = Number(cursor) || 0;
    const params = new URLSearchParams({ engine: "google_maps", type: "search", q: query, start: String(page * 20), api_key: await credential("SERPAPI_KEY") });
    const res = await fetch(`https://serpapi.com/search.json?${params}`, { signal: AbortSignal.timeout(25_000) });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      local_results?: SerpLocal[];
      place_results?: SerpLocal;
      serpapi_pagination?: { next?: string };
    };
    const results = body.local_results ?? (body.place_results ? [body.place_results] : []);
    await recordUsage("serpapi", "maps", { units: results.length, ok: res.ok && !body.error, detail: `${query} p${page}` });
    if (!res.ok || (body.error && !/hasn't returned any results/i.test(body.error))) throw new Error(`SerpAPI Maps ${res.status}: ${body.error ?? "error"}`);
    return {
      places: results.map((r) => ({
        externalId: r.place_id ?? r.data_id ?? `${r.title}-${r.address}`,
        businessName: r.title ?? "",
        websiteUrl: r.website,
        phone: r.phone,
        address: r.address,
        rating: r.rating,
        reviewCount: r.reviews,
      })),
      nextCursor: body.serpapi_pagination?.next && page < 5 ? String(page + 1) : null,
    };
  },
};
