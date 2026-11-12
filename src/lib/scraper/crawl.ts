import * as cheerio from "cheerio";
import type { CheerioAPI } from "cheerio";
import { absoluteUrl, cleanText, hostOf, isSameSite } from "./html";
import { ALLOW_ALL, parseRobots, type RobotsRules } from "./robots";

export interface CrawlOptions {
  userAgent: string;
  timeoutMs: number;
  /** Total HTML pages to fetch, homepage included. */
  maxPages: number;
  /** Bytes read per response before the body is cut off. */
  maxBytes: number;
}

export interface FetchedResource {
  /** URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  body: string;
}

export interface CrawledPage {
  url: string;
  html: string;
  $: CheerioAPI;
}

export interface CrawlResult {
  /** Homepage URL after redirects. */
  finalUrl: string;
  /** Site domain the crawl was limited to (from finalUrl). */
  domain: string;
  pages: CrawledPage[];
  robots: RobotsRules;
  blockedByRobots: boolean;
}

/** Pages worth visiting for contact details, by URL/anchor keyword. */
const PAGE_HINTS: [RegExp, number][] = [
  [/contact/, 10],
  [/get-?a-?quote|free-?quote|request-?a-?quote|quote|estimate|consultation/, 8],
  [/about|who-?we-?are|our-?story|(^|[/-])team/, 4],
];

const SKIP_EXTENSIONS = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|docx?|xlsx?|pptx?|mp[34]|mov|avi|css|js|json|xml|txt)$/i;

const HTML_TYPES = /text\/html|application\/xhtml\+xml/i;

/** Decode a capped stream using the charset from Content-Type. */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size >= maxBytes) await reader.cancel().catch(() => {});

  const charset = res.headers.get("content-type")?.match(/charset=["']?([\w-]+)/i)?.[1] ?? "utf-8";
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder("utf-8");
  }
  return decoder.decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

/** GET a URL with our user agent, timeout and size cap. Follows redirects. */
export async function fetchResource(
  url: string,
  opts: Pick<CrawlOptions, "userAgent" | "timeoutMs" | "maxBytes">,
  accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
): Promise<FetchedResource> {
  const res = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(opts.timeoutMs),
    headers: { "User-Agent": opts.userAgent, Accept: accept, "Accept-Language": "en-US,en;q=0.8" },
  });
  const contentType = res.headers.get("content-type") ?? "";
  const wanted = accept.startsWith("text/html") ? !contentType || HTML_TYPES.test(contentType) : true;
  const body = res.ok && wanted ? await readCapped(res, opts.maxBytes) : "";
  if (!res.ok || !wanted) await res.body?.cancel().catch(() => {});
  return { url: res.url || url, status: res.status, contentType, body };
}

async function loadRobots(origin: string, opts: CrawlOptions): Promise<RobotsRules> {
  try {
    const res = await fetchResource(`${origin}/robots.txt`, { ...opts, maxBytes: 512_000 }, "text/plain,*/*");
    if (res.status !== 200 || HTML_TYPES.test(res.contentType)) return ALLOW_ALL;
    return parseRobots(res.body, opts.userAgent);
  } catch {
    return ALLOW_ALL;
  }
}

/** Normalised same-site page URL (no hash), or null if it isn't a crawlable page. */
function pageUrl(href: string | undefined, base: string, domain: string): string | null {
  const abs = absoluteUrl(href, base);
  if (!abs || !isSameSite(abs, domain)) return null;
  const u = new URL(abs);
  u.hash = "";
  if (SKIP_EXTENSIONS.test(u.pathname)) return null;
  return u.toString();
}

/** Score a link by how likely it is to hold contact details (0 = not interesting). */
function scoreLink(url: string, anchor: string): number {
  const path = new URL(url).pathname.toLowerCase().replace(/[_\s]+/g, "-");
  const text = anchor.toLowerCase().replace(/\s+/g, "-");
  for (const [re, score] of PAGE_HINTS) {
    if (re.test(path)) return score;
    if (re.test(text)) return score - 1;
  }
  return 0;
}

/** Contact/quote/about links on a page, as [url, score]. */
export function candidateLinks($: CheerioAPI, base: string, domain: string): [string, number][] {
  const out = new Map<string, number>();
  $("a[href]").each((_, el) => {
    const url = pageUrl($(el).attr("href"), base, domain);
    if (!url) return;
    const score = scoreLink(url, cleanText($(el).text()) || ($(el).attr("title") ?? ""));
    if (score > 0 && score > (out.get(url) ?? 0)) out.set(url, score);
  });
  return [...out];
}

/** "fetch failed" hides the real reason (DNS, TLS, timeout) in `cause`. */
function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === "TimeoutError") return "timed out";
  const cause = err.cause as { code?: string; message?: string } | undefined;
  return cause?.code ?? cause?.message ?? err.message;
}

/** The site will never be scrapeable (dead domain, auth wall); retrying is pointless. */
export class SiteUnreachableError extends Error {}

const PERMANENT_HTTP = new Set([401, 403, 404, 410]);
const PERMANENT_NET = new Set(["ENOTFOUND", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED"]);

function samePage(a: string, b: string): boolean {
  const strip = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
  return strip(a) === strip(b);
}

/**
 * Fetch the homepage, then the most promising contact/quote/about pages
 * (same site only, robots.txt respected) up to `maxPages`. Throws if the
 * homepage itself can't be fetched.
 */
export async function crawlSite(startUrl: string, opts: CrawlOptions): Promise<CrawlResult> {
  const start = /^https?:\/\//i.test(startUrl) ? startUrl : `https://${startUrl}`;
  const robots = await loadRobots(new URL(start).origin, opts);
  if (!robots.isAllowed(start)) {
    return { finalUrl: start, domain: hostOf(start), pages: [], robots, blockedByRobots: true };
  }

  const home = await fetchResource(start, opts).catch((err: unknown) => {
    const reason = describeFetchError(err);
    throw new (PERMANENT_NET.has(reason) ? SiteUnreachableError : Error)(`Homepage fetch failed: ${reason}`);
  });
  if (home.status >= 400) {
    throw new (PERMANENT_HTTP.has(home.status) ? SiteUnreachableError : Error)(`Homepage returned HTTP ${home.status}`);
  }
  if (!home.body) throw new Error(`Homepage is not HTML (${home.contentType || "unknown type"})`);

  const finalUrl = home.url;
  const domain = hostOf(finalUrl);
  // A redirect to another host (e.g. a rebrand) gets its own robots.txt.
  const siteRobots = hostOf(start) === domain ? robots : await loadRobots(new URL(finalUrl).origin, opts);

  const homePage: CrawledPage = { url: finalUrl, html: home.body, $: cheerio.load(home.body) };
  const pages = [homePage];
  const visited = new Set([start, finalUrl]);
  const queue = new Map<string, number>(candidateLinks(homePage.$, finalUrl, domain));

  // No contact link found (JS menus etc.): try the usual paths.
  if (![...queue.values()].some((s) => s >= 9)) {
    for (const path of ["/contact", "/contact-us"]) queue.set(new URL(path, finalUrl).toString(), 1);
  }

  while (pages.length < opts.maxPages && queue.size > 0) {
    const [next] = [...queue].sort((a, b) => b[1] - a[1])[0];
    queue.delete(next);
    if ([...visited].some((v) => samePage(v, next)) || !siteRobots.isAllowed(next)) continue;
    visited.add(next);
    try {
      const res = await fetchResource(next, opts);
      if (res.status >= 400 || !res.body || !isSameSite(res.url, domain)) continue;
      if (res.url !== next && [...visited].some((v) => samePage(v, res.url))) continue;
      visited.add(res.url);
      const page: CrawledPage = { url: res.url, html: res.body, $: cheerio.load(res.body) };
      pages.push(page);
      for (const [url, score] of candidateLinks(page.$, page.url, domain)) {
        if (!queue.has(url) && ![...visited].some((v) => samePage(v, url))) queue.set(url, score - 1);
      }
    } catch {
      // A broken secondary page shouldn't sink the whole scrape.
    }
  }

  return { finalUrl, domain, pages, robots: siteRobots, blockedByRobots: false };
}
