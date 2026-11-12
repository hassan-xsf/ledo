import { serperPost } from "./serper";
import * as cheerio from "cheerio";
import { getSetting, type Settings } from "@/lib/settings";
import { BROWSER_UA, credential, ProviderLimitError, recordUsage, usageSince } from "./config";

/**
 * Web search, used to find Instagram / Facebook accounts with queries like
 * site:instagram.com "DM to order" lahore. The one picked in Settings →
 * Providers runs first; any other configured one is the fallback:
 *
 *   duckduckgo  free, no key. Scrapes html.duckduckgo.com; rate limited if pushed.
 *   searxng     free, self-hosted (SEARXNG_URL, JSON format enabled). Unlimited.
 *   serper      Google results. 2,500 free queries once per account (SERPER_API_KEY, comma-separate several keys to rotate).
 *   serpapi     Google results. 250 free searches a month, no card (SERPAPI_KEY).
 *   brave       $5 free credit a month ≈ 1,000 queries, card required (BRAVE_API_KEY).
 */

export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
}

export type SearchProviderId = "duckduckgo" | "searxng" | "serper" | "serpapi" | "brave";

/** Fallback order after the provider picked in Settings. */
const FALLBACK: SearchProviderId[] = ["serper", "serpapi", "brave", "searxng", "duckduckgo"];
const KEY: Partial<Record<SearchProviderId, string>> = {
  serper: "SERPER_API_KEY",
  serpapi: "SERPAPI_KEY",
  brave: "BRAVE_API_KEY",
  searxng: "SEARXNG_URL",
};

/** Configured search providers, the Settings choice first. */
async function searchChain(): Promise<SearchProviderId[]> {
  const { search } = await getSetting("providers");
  const order = [...new Set([search, ...FALLBACK])];
  const ok = await Promise.all(order.map(async (id) => !KEY[id] || !!(await credential(KEY[id]!))));
  return order.filter((_, i) => ok[i]);
}

export async function searchUnavailable(): Promise<string | null> {
  return (await searchChain()).length ? null : "No search provider configured";
}

/** Paid/quota'd providers stop at their monthly limit (calls this month, incl. Maps calls). */
export async function overLimit(id: SearchProviderId, p: Settings["providers"]): Promise<string | null> {
  const limit = id === "serpapi" ? p.serpapiMonthlyLimit : id === "serper" || id === "brave" ? p.searchMonthlyLimit : null;
  if (limit === null) return null;
  return (await usageSince(id)).calls >= limit ? `${id}: monthly limit of ${limit} calls reached` : null;
}

/**
 * Run `fn` on each configured provider in order until one succeeds, so a
 * free quota running dry (or DuckDuckGo blocking) falls through to the next.
 */
export async function withFallback<T>(
  ids: SearchProviderId[],
  operation: string,
  detail: string,
  fn: (id: SearchProviderId) => Promise<{ value: T; units: number }>,
): Promise<T> {
  const p = await getSetting("providers");
  const errors: string[] = [];
  for (const id of ids) {
    const limited = await overLimit(id, p);
    if (limited) {
      errors.push(limited);
      continue;
    }
    try {
      const { value, units } = await fn(id);
      await recordUsage(id, operation, { units, detail });
      return value;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await recordUsage(id, operation, { units: 0, ok: false, detail: `${detail}: ${message}` });
      errors.push(`${id}: ${message}`);
    }
  }
  throw new ProviderLimitError(errors.join("; ") || "No provider configured");
}

/** One page (0-based) of results for `query`. */
export async function webSearch(query: string, opts: { page?: number; country?: string | null } = {}): Promise<SearchResult[]> {
  const page = opts.page ?? 0;
  const country = opts.country?.trim().toLowerCase() || undefined;
  return withFallback(await searchChain(), "search", query, async (id) => {
    const results =
      id === "serper"
        ? await serper(query, page, country)
        : id === "serpapi"
          ? await serpapi(query, page, country)
          : id === "brave"
            ? await brave(query, page, country)
            : id === "searxng"
              ? await searxng(query, page)
              : await duckduckgo(query, page, country);
    return { value: results, units: results.length };
  });
}

async function getJson(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function serper(q: string, page: number, gl?: string): Promise<SearchResult[]> {
  const { res, json } = await serperPost("search", { q, page: page + 1, num: 10, ...(gl ? { gl } : {}) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${String(json.message ?? "error").slice(0, 200)}`);
  const data = json as { organic?: { link: string; title?: string; snippet?: string }[] };
  return (data.organic ?? []).map((r) => ({ url: r.link, title: r.title ?? "", snippet: r.snippet ?? "" }));
}

async function serpapi(q: string, page: number, gl?: string): Promise<SearchResult[]> {
  const params = new URLSearchParams({ engine: "google", q, start: String(page * 10), num: "10", api_key: await credential("SERPAPI_KEY") });
  if (gl) params.set("gl", gl);
  const data = (await getJson(`https://serpapi.com/search.json?${params}`, {})) as {
    error?: string;
    organic_results?: { link: string; title?: string; snippet?: string }[];
  };
  if (data.error && !/hasn't returned any results/i.test(data.error)) throw new Error(`SerpAPI: ${data.error}`);
  return (data.organic_results ?? []).map((r) => ({ url: r.link, title: r.title ?? "", snippet: r.snippet ?? "" }));
}

async function brave(q: string, page: number, country?: string): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q, count: "20", offset: String(Math.min(page, 9)) });
  if (country) params.set("country", country);
  const data = (await getJson(`https://api.search.brave.com/res/v1/web/search?${params}`, {
    headers: { "X-Subscription-Token": await credential("BRAVE_API_KEY"), Accept: "application/json" },
  })) as { web?: { results?: { url: string; title?: string; description?: string }[] } };
  return (data.web?.results ?? []).map((r) => ({ url: r.url, title: r.title ?? "", snippet: stripTags(r.description ?? "") }));
}

export async function searxng(q: string, page: number): Promise<SearchResult[]> {
  const base = (await credential("SEARXNG_URL")).replace(/\/+$/, "");
  const params = new URLSearchParams({ q, format: "json", pageno: String(page + 1) });
  const data = (await getJson(`${base}/search?${params}`, { headers: { Accept: "application/json" } })) as {
    results?: { url: string; title?: string; content?: string }[];
  };
  return (data.results ?? []).map((r) => ({ url: r.url, title: r.title ?? "", snippet: r.content ?? "" }));
}

async function duckduckgo(q: string, page: number, country?: string): Promise<SearchResult[]> {
  const body = new URLSearchParams({ q, s: String(page * 30), dc: String(page * 30 + 1), kl: country ? `${country}-en` : "wt-wt" });
  const res = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    body,
    headers: { "User-Agent": BROWSER_UA, "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" },
    signal: AbortSignal.timeout(20_000),
  });
  const html = await res.text();
  if (!res.ok || /anomaly-modal|challenge-form/.test(html)) {
    throw new ProviderLimitError(`DuckDuckGo is rate limiting (HTTP ${res.status}); it recovers after a while. Slow the schedule or switch to Serper/SearXNG`);
  }
  return parseDuckDuckGo(html);
}

export function parseDuckDuckGo(html: string): SearchResult[] {
  const $ = cheerio.load(html);
  const out: SearchResult[] = [];
  $(".result").each((_, el) => {
    const a = $(el).find("a.result__a").first();
    let href = a.attr("href") ?? "";
    // Links go through //duckduckgo.com/l/?uddg=<encoded target>
    const uddg = /[?&]uddg=([^&]+)/.exec(href)?.[1];
    if (uddg) href = decodeURIComponent(uddg);
    if (href.startsWith("//")) href = `https:${href}`;
    if (!/^https?:\/\//.test(href)) return;
    out.push({ url: href, title: a.text().trim(), snippet: $(el).find(".result__snippet").text().trim() });
  });
  return out;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "");
}
