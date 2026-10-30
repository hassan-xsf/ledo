import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialSources, type SocialSource } from "@/db/schema";
import type { JobOptions, JobResult, SocialPlatform } from "@/lib/types";
import { apifyUnavailable } from "@/providers/apify";
import { ProviderLimitError } from "@/providers/config";
import { adLibraryAdvertisers, facebookHandle } from "@/providers/facebook";
import { instagramCommenters, instagramHashtagOwners, instagramProfiles } from "@/providers/instagram";
import { parseCount } from "@/providers/normalize";
import { searchUnavailable, webSearch, type SearchResult } from "@/providers/search";
import { insertSeeds, normalizeHandle, type Seed } from "./leads";

/**
 * social-discover: each active source adds up to maxPerRun new accounts.
 * Sources rotate through their keywords/accounts one step per run, so a
 * frequent schedule spreads calls out instead of bursting.
 */

/** Search result pages read per keyword before moving to the next one. */
const PAGES_PER_KEYWORD = 3;
/** Search calls per source per run (keeps free search engines happy). */
const SEARCH_CALLS_PER_RUN = 3;

const IG_RESERVED = /^(p|reel|reels|tv|explore|stories|accounts|about|developer|legal|direct|web|sessions|emails|challenge|privacy|terms|directory|popular|topics|locations)$/;

const H = "([A-Za-z0-9._]{2,30})";
/** Where Google puts a post's owner, most reliable first. */
const OWNER_PATTERNS = [
  new RegExp(`\\(@${H}\\)`), // title: "Noor Threads (@noor.threads) on Instagram"
  new RegExp(`comments? - ${H} on [A-Z][a-z]+ \\d{1,2}, \\d{4}`), // "11 comments - tajwar.official on May 17, 2026"
  new RegExp(`(?:^|[\\s.])${H} on [A-Z][a-z]+ \\d{1,2}, \\d{4}:`),
  new RegExp(`(?:^|\\s)${H}\\.? •\\.? Follow`), // "mirare_official_. •. Follow"
  new RegExp(`\\d+ likes?\\. ${H}(?:\\s|$)`), // "21 likes. khadijairshadclothing"
  new RegExp(`(?:^|\\s)@${H}`), // first @mention, last resort
];

/** Owner handle of a post/reel search hit, from its title and snippet. */
export function postOwner(title: string, snippet: string): string | null {
  for (const re of OWNER_PATTERNS) {
    for (const text of [title, snippet]) {
      const m = re.exec(text)?.[1]?.replace(/\.+$/, "");
      if (m && /[a-z]/i.test(m)) return m;
    }
  }
  return null;
}

/** Turn a search hit into a seed, or null if it isn't a profile/post on `platform`. */
export function parseSearchResult(r: SearchResult, platform: SocialPlatform): (Seed & { handle: string }) | null {
  const text = `${r.title} ${r.snippet}`;
  const followers = /([\d.,]+\s*[KMB]?)\s+(?:Followers|followers|likes|Likes)/.exec(text)?.[1];
  let handle: string | null = null;
  if (platform === "instagram") {
    let u: URL;
    try {
      u = new URL(r.url);
    } catch {
      return null;
    }
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return null;
    const first = u.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
    if (!first) return null;
    if (IG_RESERVED.test(first)) {
      if (!/^(p|reel|reels|tv)$/.test(first)) return null;
      handle = postOwner(r.title, r.snippet);
    } else {
      handle = first;
    }
  } else {
    handle = facebookHandle(r.url);
  }
  const clean = handle ? normalizeHandle(platform, handle) : null;
  if (!clean) return null;
  return {
    platform,
    handle: clean,
    foundVia: "search",
    seedText: text.slice(0, 600),
    followers: followers ? parseCount(followers) : undefined,
  };
}

function searchQuery(source: SocialSource, keyword: string): string {
  const site = source.platform === "instagram" ? "site:instagram.com" : "site:facebook.com";
  const place = source.city?.trim() || "";
  return [site, `"${keyword}"`, place ? `"${place}"` : "", source.niche?.trim() ?? ""].filter(Boolean).join(" ");
}

interface SourceRun {
  inserted: number;
  cursor: SocialSource["cursor"];
  note: string;
}

async function runSearchSource(source: SocialSource): Promise<SourceRun> {
  const reason = await searchUnavailable();
  if (reason) throw new ProviderLimitError(reason);
  let { index, page } = source.cursor;
  let inserted = 0;
  let calls = 0;
  while (calls < SEARCH_CALLS_PER_RUN && inserted < source.maxPerRun) {
    const keyword = source.keywords[index % source.keywords.length];
    const query = searchQuery(source, keyword);
    const results = await webSearch(query, { page, country: source.country });
    calls++;
    const seeds = results
      .map((r) => parseSearchResult(r, source.platform))
      .filter((s): s is NonNullable<typeof s> => !!s)
      .map((s) => ({ ...s, sourceId: source.id, foundVia: `search: ${keyword}${source.city ? ` · ${source.city}` : ""}` }));
    inserted += await insertSeeds(seeds.slice(0, source.maxPerRun - inserted));
    if (results.length === 0 || page + 1 >= PAGES_PER_KEYWORD) {
      index = (index + 1) % source.keywords.length;
      page = 0;
    } else {
      page++;
    }
  }
  return { inserted, cursor: { index, page }, note: `${calls} searches` };
}

async function runHashtagSource(source: SocialSource): Promise<SourceRun> {
  const reason = await apifyUnavailable();
  if (reason) throw new ProviderLimitError(`Hashtag sources need Apify: ${reason}`);
  const index = source.cursor.index % source.keywords.length;
  const tag = source.keywords[index].replace(/^#/, "");
  const owners = await instagramHashtagOwners([tag], source.maxPerRun * 2);
  const inserted = await insertSeeds(
    owners.map((o) => ({ platform: "instagram" as const, handle: o.handle, sourceId: source.id, foundVia: `#${tag}`, seedText: o.text })),
  );
  return { inserted, cursor: { index: index + 1, page: 0 }, note: `#${tag}: ${owners.length} posts` };
}

async function runAdLibrarySource(source: SocialSource): Promise<SourceRun> {
  const reason = await apifyUnavailable();
  if (reason) throw new ProviderLimitError(`Ad Library sources need Apify: ${reason}`);
  if (!source.country) throw new Error("Ad Library sources need a country");
  const index = source.cursor.index % source.keywords.length;
  const keyword = source.keywords[index];
  const pages = await adLibraryAdvertisers(keyword, source.country, source.maxPerRun * 3);
  const inserted = await insertSeeds(
    pages.slice(0, source.maxPerRun).map((p) => ({
      platform: "facebook" as const,
      handle: p.handle,
      sourceId: source.id,
      foundVia: `ad library: ${keyword}`,
      seedText: p.text,
    })),
  );
  return { inserted, cursor: { index: index + 1, page: 0 }, note: `"${keyword}": ${pages.length} advertisers with a message button` };
}

/** Supplier / big niche accounts: who they tag and who comments on their posts. */
async function runAccountsSource(source: SocialSource): Promise<SourceRun> {
  if (source.platform !== "instagram") throw new Error("Account sources support Instagram only");
  const index = source.cursor.index % source.accounts.length;
  const account = normalizeHandle("instagram", source.accounts[index]);
  if (!account) throw new Error(`Invalid account "${source.accounts[index]}"`);
  const profile = (await instagramProfiles([account])).get(account);
  if (!profile) return { inserted: 0, cursor: { index: index + 1, page: 0 }, note: `@${account} not found` };

  const seeds: Seed[] = [];
  for (const post of profile.posts) {
    for (const h of post.tagged) seeds.push({ platform: "instagram", handle: h, sourceId: source.id, foundVia: `tagged by @${account}` });
  }
  let commenters = 0;
  if (!(await apifyUnavailable())) {
    const urls = profile.posts.map((p) => p.url).filter((u): u is string => !!u).slice(0, 3);
    const found = await instagramCommenters(urls, Math.ceil((source.maxPerRun * 2) / Math.max(urls.length, 1)));
    commenters = found.length;
    for (const c of found) {
      seeds.push({ platform: "instagram", handle: c.handle, sourceId: source.id, foundVia: `commented on @${account}`, seedText: c.text });
    }
  }
  const inserted = await insertSeeds(seeds.filter((s) => s.handle !== account).slice(0, source.maxPerRun));
  return {
    inserted,
    cursor: { index: index + 1, page: 0 },
    note: `@${account}: ${seeds.length - commenters} tagged, ${commenters} commenters`,
  };
}

const RUNNERS: Record<SocialSource["type"], (s: SocialSource) => Promise<SourceRun>> = {
  search: runSearchSource,
  hashtag: runHashtagSource,
  ad_library: runAdLibrarySource,
  accounts: runAccountsSource,
};

export async function runSocialDiscoverJob(opts: JobOptions = {}): Promise<JobResult> {
  const sources = await db
    .select()
    .from(socialSources)
    .where(opts.campaignId ? eq(socialSources.id, opts.campaignId) : eq(socialSources.active, true))
    .orderBy(socialSources.id);
  if (sources.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No active social sources" };

  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  const notes: string[] = [];
  for (const source of sources) {
    const empty = source.type === "accounts" ? source.accounts.length === 0 : source.keywords.length === 0;
    if (empty) {
      notes.push(`${source.name}: no ${source.type === "accounts" ? "accounts" : "keywords"} set`);
      continue;
    }
    result.processed++;
    try {
      const run = await RUNNERS[source.type](source);
      result.succeeded += run.inserted;
      await db
        .update(socialSources)
        .set({ cursor: run.cursor, lastRunAt: new Date(), lastError: null, totalFound: sql`${socialSources.totalFound} + ${run.inserted}` })
        .where(eq(socialSources.id, source.id));
      notes.push(`${source.name}: ${run.inserted} new (${run.note})`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!(err instanceof ProviderLimitError)) result.failed++;
      await db.update(socialSources).set({ lastRunAt: new Date(), lastError: message }).where(eq(socialSources.id, source.id));
      notes.push(`${source.name}: ${message}`);
    }
  }
  return { ...result, message: notes.join("; ") };
}
