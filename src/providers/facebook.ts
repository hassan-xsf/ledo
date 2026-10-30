import * as cheerio from "cheerio";
import { getSetting } from "@/lib/settings";
import type { SocialProfile } from "@/lib/types";
import { runActor } from "./apify";
import { BROWSER_UA, ProviderLimitError, recordUsage, sleep, startOfDayUtc, usageSince } from "./config";
import { arr, num, parseCount, str } from "./normalize";

/**
 * Facebook Pages and the Ad Library, public logged-out data only.
 *
 *   apify   settings.providers.apifyFacebookPagesActor / apifyAdLibraryActor
 *   direct  the Page's public HTML (title, description, likes, links, emails).
 *           Free; Ad Library always needs Apify.
 */

export function facebookUrl(handle: string): string {
  return `https://www.facebook.com/${handle}`;
}

/** "https://www.facebook.com/noorthreads/?ref=x" -> "noorthreads"; null for non-page URLs. */
export function facebookHandle(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)facebook\.com$|(^|\.)fb\.com$/.test(u.hostname)) return null;
  const id = u.searchParams.get("id");
  if (u.pathname.startsWith("/profile.php")) return id && /^\d+$/.test(id) ? id : null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts[0] === "pages" && parts.length >= 3) return /^\d+$/.test(parts.at(-1)!) ? parts.at(-1)! : null;
  const first = parts[0]?.toLowerCase();
  const reserved = /^(groups|events|watch|marketplace|people|search|login|share|sharer|story\.php|photo|photo\.php|reel|reels|hashtag|help|policies|ads|business|gaming|permalink\.php|l\.php|home\.php|media|stories|notes|plugins|dialog|privacy|settings)$/;
  if (!first || reserved.test(first) || !/^[a-z0-9.\-]{3,80}$/.test(first)) return null;
  return first;
}

/** Same contract as instagramProfiles: null = not found, missing = not fetched yet. */
export async function facebookPages(handles: string[]): Promise<Map<string, SocialProfile | null>> {
  const providers = await getSetting("providers");
  const out = new Map<string, SocialProfile | null>();
  if (handles.length === 0) return out;

  if (providers.facebookPages === "apify") {
    const items = await runActor(
      providers.apifyFacebookPagesActor,
      { startUrls: handles.map((h) => ({ url: facebookUrl(h) })) },
      { operation: "facebook-pages", maxItems: handles.length },
    );
    for (const item of items) {
      const p = pageFromApify(item);
      if (p) out.set(p.handle, p);
    }
    for (const h of handles) if (!out.has(h)) out.set(h, null);
    return out;
  }

  for (const [i, handle] of handles.entries()) {
    const today = await usageSince("facebook-direct", startOfDayUtc());
    if (today.calls >= providers.directDailyLimit) {
      if (out.size === 0) throw new ProviderLimitError(`Direct Facebook limit of ${providers.directDailyLimit}/day reached`);
      break;
    }
    if (i > 0) await sleep(providers.directDelaySeconds * 1000);
    try {
      out.set(handle, await directPage(handle));
    } catch (err) {
      if (err instanceof ProviderLimitError && out.size > 0) break;
      throw err;
    }
  }
  return out;
}

async function directPage(handle: string): Promise<SocialProfile | null> {
  const res = await fetch(facebookUrl(handle), {
    headers: { "User-Agent": BROWSER_UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(20_000),
  });
  await recordUsage("facebook-direct", "page", { ok: res.ok || res.status === 404, detail: `${handle} HTTP ${res.status}` });
  if (res.status === 404) return null;
  if (!res.ok) throw new ProviderLimitError(`Facebook refused the logged-out request (HTTP ${res.status})`);
  return pageFromHtml(handle, await res.text());
}

export function pageFromHtml(handle: string, html: string): SocialProfile | null {
  const $ = cheerio.load(html);
  const meta = (p: string) => $(`meta[property="${p}"]`).attr("content")?.trim();
  const title = meta("og:title");
  if (!title || /^(facebook|log in|log into facebook)/i.test(title)) return null;
  const description = meta("og:description") ?? "";
  const links = new Set<string>();
  for (const m of html.matchAll(/l\.facebook\.com\/l\.php\?u=([^&"\\]+)/g)) {
    try {
      links.add(decodeURIComponent(m[1]));
    } catch {
      /* bad escape */
    }
  }
  for (const m of html.matchAll(/https?:\\?\/\\?\/(?:wa\.me|api\.whatsapp\.com)[^"'\s<]*/g)) links.add(m[0].replace(/\\\//g, "/"));
  const email = [...html.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)]
    .map((m) => m[0])
    .find((e) => !/facebook|fbcdn|meta\.com|example/i.test(e));
  const likes = /([\d.,]+\s*[KMB]?)\s+(?:likes|followers)/i.exec(description)?.[1];
  return {
    platform: "facebook",
    handle,
    displayName: title,
    bio: description,
    followers: likes ? parseCount(likes) : undefined,
    externalUrls: [...links],
    businessEmail: email,
    profilePicUrl: meta("og:image"),
    posts: [],
    related: [],
  };
}

export function pageFromApify(item: unknown): SocialProfile | null {
  const url = str(item, ["facebookUrl", "pageUrl", "url", "inputUrl"]);
  const handle = (url ? facebookHandle(url) : null) ?? str(item, ["pageName", "pageId"])?.toLowerCase();
  if (!handle) return null;
  const ig = arr(item, ["instagram"]).map((x) => str(x, ["username"]) ?? (typeof x === "string" ? x : undefined))[0];
  return {
    platform: "facebook",
    handle,
    displayName: str(item, ["title", "name", "pageName"]),
    bio: [str(item, ["intro"]), ...arr(item, ["info"]).filter((x): x is string => typeof x === "string")].filter(Boolean).join("\n"),
    category: arr(item, ["categories"]).filter((x): x is string => typeof x === "string").join(", ") || str(item, ["category"]),
    followers: num(item, ["followers", "likes", "followersCount"]),
    externalUrls: [...arr(item, ["websites"]).filter((x): x is string => typeof x === "string"), str(item, ["website"])].filter(
      (x): x is string => !!x,
    ),
    businessEmail: str(item, ["email"]),
    businessPhone: str(item, ["phone"]),
    linkedPage: ig?.replace(/^@/, ""),
    runningAds: /currently running ads/i.test(str(item, ["ad_status", "adStatus"]) ?? "") || undefined,
    profilePicUrl: str(item, ["profilePictureUrl", "profilePhoto"]),
    posts: [],
    related: [],
  };
}

/** Pages running ads with a messaging button ("Send message", WhatsApp, Instagram DM). */
export async function adLibraryAdvertisers(keyword: string, country: string, limit: number): Promise<{ handle: string; text: string }[]> {
  const { apifyAdLibraryActor } = await getSetting("providers");
  const params = new URLSearchParams({
    active_status: "active",
    ad_type: "all",
    country: country.toUpperCase(),
    q: keyword,
    search_type: "keyword_unordered",
    media_type: "all",
  });
  const items = await runActor(
    apifyAdLibraryActor,
    { urls: [{ url: `https://www.facebook.com/ads/library/?${params}` }], count: limit, "scrapePageAds.activeStatus": "active" },
    { operation: "ad-library", maxItems: limit },
  );
  const out = new Map<string, string>();
  for (const ad of items) {
    const cta = `${str(ad, ["snapshot.cta_type", "ctaType", "cta_type"]) ?? ""} ${str(ad, ["snapshot.cta_text", "ctaText"]) ?? ""}`;
    if (!/MESSAGE|WHATSAPP|send message|message/i.test(cta)) continue;
    const pageUrl = str(ad, ["snapshot.page_profile_uri", "pageProfileUri", "page_profile_uri"]);
    const handle = (pageUrl ? facebookHandle(pageUrl) : null) ?? str(ad, ["page_id", "pageId", "snapshot.page_id"]);
    if (!handle || out.has(handle)) continue;
    const body = str(ad, ["snapshot.body.text", "snapshot.body.markup.__html", "adText"]) ?? "";
    out.set(handle, `Ad (${cta.trim()}): ${body.slice(0, 300)}`);
  }
  return [...out].map(([handle, text]) => ({ handle, text }));
}
