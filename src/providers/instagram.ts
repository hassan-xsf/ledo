import { getSetting } from "@/lib/settings";
import type { SocialPost, SocialProfile } from "@/lib/types";
import { runActor } from "./apify";
import { BROWSER_UA, credential, ProviderLimitError, recordUsage, sleep, startOfDayUtc, usageSince } from "./config";
import { arr, at, bool, isoDate, num, obj, str, usernames } from "./normalize";

/**
 * Instagram, public logged-out data only. Never uses an Instagram login.
 *
 *   graph   official Business Discovery API via your own IG business account (profiles only). Free.
 *   apify   settings.providers.apifyInstagram*Actor (profiles, comments, hashtags)
 *   direct  instagram.com's public web_profile_info endpoint. Free, but rate
 *           limited per IP, so it is paced (directDelaySeconds) and capped
 *           (directDailyLimit). Works best from a home connection.
 */

const IG_APP_ID = "936619743392459";

/**
 * Profiles keyed by lowercase handle. null = the account doesn't exist (or
 * isn't public); a handle missing from the map wasn't fetched this time
 * (daily cap or rate limit) and should be retried later.
 */
export async function instagramProfiles(handles: string[]): Promise<Map<string, SocialProfile | null>> {
  const providers = await getSetting("providers");
  const out = new Map<string, SocialProfile | null>();
  if (handles.length === 0) return out;

  if (providers.instagramProfiles === "graph") {
    for (const handle of handles) {
      const hour = await usageSince("instagram-graph", new Date(Date.now() - 3_600_000));
      if (hour.calls >= providers.graphHourlyLimit) {
        if (out.size === 0) throw new ProviderLimitError(`Instagram Graph limit of ${providers.graphHourlyLimit}/hour reached`);
        break; // the rest are retried next run
      }
      out.set(handle, await graphProfile(handle));
    }
    return out;
  }

  if (providers.instagramProfiles === "apify") {
    const items = await runActor(providers.apifyInstagramProfileActor, { usernames: handles }, {
      operation: "instagram-profiles",
      maxItems: handles.length,
    });
    for (const item of items) {
      const p = profileFromApify(item);
      if (p) out.set(p.handle, p);
    }
    for (const h of handles) if (!out.has(h)) out.set(h, null);
    return out;
  }

  for (const [i, handle] of handles.entries()) {
    const today = await usageSince("instagram-direct", startOfDayUtc());
    if (today.calls >= providers.directDailyLimit) {
      if (out.size === 0) throw new ProviderLimitError(`Direct Instagram limit of ${providers.directDailyLimit}/day reached`);
      break;
    }
    if (i > 0) await sleep(providers.directDelaySeconds * 1000);
    try {
      out.set(handle, await directProfile(handle));
    } catch (err) {
      if (err instanceof ProviderLimitError && out.size > 0) break;
      throw err;
    }
  }
  return out;
}

async function directProfile(handle: string): Promise<SocialProfile | null> {
  const res = await fetch(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(handle)}`, {
    headers: { "x-ig-app-id": IG_APP_ID, "User-Agent": BROWSER_UA, Accept: "*/*", "Accept-Language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(20_000),
  });
  const ok = res.status === 200 || res.status === 404;
  await recordUsage("instagram-direct", "profile", { ok, detail: `${handle} HTTP ${res.status}` });
  if (res.status === 404) return null;
  if (res.ok) {
    const user = at(await res.json(), "data.user");
    return user ? profileFromWeb(user) : null;
  }
  return previewProfile(handle, res.status);
}

const GRAPH_FIELDS =
  "username,name,biography,website,followers_count,follows_count,media_count,profile_picture_url," +
  "media.limit(12){caption,permalink,timestamp,media_type,media_url,thumbnail_url,comments_count,like_count}";

/**
 * Official Business Discovery: any business/creator account's public profile
 * and recent posts, looked up through your own IG business account. Free.
 * Personal accounts can't be looked up and come back null.
 * Keys: IG_GRAPH_TOKEN (long-lived user token) and IG_GRAPH_USER_ID.
 */
async function graphProfile(handle: string): Promise<SocialProfile | null> {
  const [token, me] = await Promise.all([credential("IG_GRAPH_TOKEN"), credential("IG_GRAPH_USER_ID")]);
  if (!token || !me) throw new ProviderLimitError("IG_GRAPH_TOKEN / IG_GRAPH_USER_ID are not set");
  if (!/^[a-z0-9._]{1,30}$/.test(handle)) return null; // it's spliced into the fields expression
  const url = `https://graph.facebook.com/v23.0/${me}?fields=${encodeURIComponent(`business_discovery.username(${handle}){${GRAPH_FIELDS}}`)}&access_token=${token}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  const err = obj(at(body, "error"));
  const code = num(err, ["code"]);
  await recordUsage("instagram-graph", "profile", { ok: res.ok || code === 110, detail: `${handle} HTTP ${res.status}${code ? ` code ${code}` : ""}` });
  if (res.ok) return profileFromGraph(at(body, "business_discovery"));
  if ([4, 17, 32, 613].includes(code ?? 0)) throw new ProviderLimitError(`Instagram Graph rate limited: ${str(err, ["message"])}`);
  if (code === 190) throw new ProviderLimitError(`IG_GRAPH_TOKEN expired or invalid: ${str(err, ["message"])}`);
  // 110 / "Cannot find User": not a business/creator account, or doesn't exist.
  if (code === 110 || /cannot find user|invalid user id/i.test(str(err, ["message", "error_user_msg"]) ?? "")) return null;
  throw new Error(`Instagram Graph HTTP ${res.status}: ${str(err, ["message"]) ?? "unknown error"}`);
}

export function profileFromGraph(u: unknown): SocialProfile | null {
  const handle = str(u, ["username"])?.toLowerCase();
  if (!handle) return null;
  const posts: SocialPost[] = arr(u, ["media.data"]).map((m) => ({
    url: str(m, ["permalink"]),
    caption: str(m, ["caption"]),
    imageUrl: str(m, [str(m, ["media_type"]) === "VIDEO" ? "thumbnail_url" : "media_url", "thumbnail_url", "media_url"]),
    timestamp: isoDate(at(m, "timestamp")),
    commentsCount: num(m, ["comments_count"]),
    likesCount: num(m, ["like_count"]),
    comments: [],
    tagged: [],
  }));
  return {
    platform: "instagram",
    handle,
    displayName: str(u, ["name"]),
    bio: str(u, ["biography"]),
    followers: num(u, ["followers_count"]),
    following: num(u, ["follows_count"]),
    postsCount: num(u, ["media_count"]),
    isBusiness: true, // Business Discovery only finds business/creator accounts
    isPrivate: false,
    profilePicUrl: str(u, ["profile_picture_url"]),
    externalUrls: [str(u, ["website"])].filter((x): x is string => !!x),
    posts,
    related: [],
  };
}

/**
 * Fallback when the JSON endpoint is rate limited: the public link-preview
 * HTML (what chat apps see when a profile link is shared). Only name and
 * counts; no bio, links or posts, so qualification leans on the search snippet.
 */
async function previewProfile(handle: string, apiStatus: number): Promise<SocialProfile | null> {
  const res = await fetch(`https://www.instagram.com/${encodeURIComponent(handle)}/`, {
    headers: { "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Accept-Language": "en-US,en;q=0.9" },
    signal: AbortSignal.timeout(20_000),
  });
  await recordUsage("instagram-direct", "preview", { ok: res.ok, detail: `${handle} HTTP ${res.status}` });
  if (res.status === 404) return null;
  if (!res.ok) throw new ProviderLimitError(`Instagram refused logged-out requests (HTTP ${apiStatus}/${res.status}); pausing direct fetches`);
  const html = await res.text();
  const meta = (p: string) => new RegExp(`<meta[^>]+property="${p}"[^>]+content="([^"]*)"`).exec(html)?.[1]?.replace(/&#064;/g, "@").replace(/&amp;/g, "&");
  const description = meta("og:description");
  // A 200 without profile meta is Instagram's "page isn't available" page.
  if (!description || !/Followers/i.test(description)) return null;
  const count = (label: string) => num({ v: new RegExp(`([\\d.,]+\\s*[KMB]?)\\s+${label}`, "i").exec(description)?.[1] }, ["v"]);
  return {
    platform: "instagram",
    handle,
    displayName: /from (.+?) \(@/.exec(description)?.[1] ?? meta("og:title")?.replace(/\s*\(@.*$/, ""),
    followers: count("Followers"),
    following: count("Following"),
    postsCount: count("Posts"),
    profilePicUrl: meta("og:image"),
    externalUrls: [],
    posts: [],
    related: [],
    partial: true,
  };
}

/** Shape of web_profile_info's data.user (also what some actors return raw). */
export function profileFromWeb(u: unknown): SocialProfile | null {
  const handle = str(u, ["username"])?.toLowerCase();
  if (!handle) return null;
  const posts: SocialPost[] = arr(u, ["edge_owner_to_timeline_media.edges"]).map((e) => {
    const n = obj(at(e, "node"));
    return {
      url: str(n, ["shortcode"]) ? `https://www.instagram.com/p/${str(n, ["shortcode"])}/` : undefined,
      caption: str(n, ["edge_media_to_caption.edges.0.node.text"]),
      imageUrl: str(n, ["display_url", "thumbnail_src"]),
      timestamp: isoDate(at(n, "taken_at_timestamp")),
      commentsCount: num(n, ["edge_media_to_comment.count"]),
      likesCount: num(n, ["edge_liked_by.count", "edge_media_preview_like.count"]),
      comments: arr(n, ["edge_media_to_comment.edges", "edge_media_preview_comment.edges"])
        .map((c) => str(c, ["node.text"]))
        .filter((t): t is string => !!t),
      tagged: [
        ...usernames(arr(n, ["edge_media_to_tagged_user.edges"])),
        ...usernames(arr(n, ["coauthor_producers"])),
      ],
    };
  });
  return {
    platform: "instagram",
    handle,
    displayName: str(u, ["full_name"]),
    bio: str(u, ["biography"]),
    category: str(u, ["category_name", "business_category_name", "overall_category_name"]),
    followers: num(u, ["edge_followed_by.count", "follower_count"]),
    following: num(u, ["edge_follow.count", "following_count"]),
    postsCount: num(u, ["edge_owner_to_timeline_media.count", "media_count"]),
    isBusiness: bool(u, ["is_business_account", "is_professional_account"]),
    isPrivate: bool(u, ["is_private"]),
    profilePicUrl: str(u, ["profile_pic_url_hd", "profile_pic_url"]),
    externalUrls: [
      ...arr(u, ["bio_links"]).map((l) => str(l, ["url", "lynx_url"])),
      str(u, ["external_url"]),
    ].filter((x): x is string => !!x),
    businessEmail: str(u, ["business_email", "public_email"]),
    businessPhone: str(u, ["business_phone_number", "public_phone_number"]),
    linkedPage: str(u, ["connected_fb_page.username", "fb_profile_biolink.url"]),
    posts,
    related: usernames(arr(u, ["edge_related_profiles.edges"])),
  };
}

/** apify/instagram-profile-scraper and look-alike actors. */
export function profileFromApify(item: unknown): SocialProfile | null {
  if (at(item, "edge_owner_to_timeline_media")) return profileFromWeb(item);
  const handle = str(item, ["username", "userName", "ownerUsername"])?.toLowerCase();
  // Actors return a stub ({ username, error }) for missing or restricted accounts.
  if (!handle || str(item, ["error", "errorDescription"]) || num(item, ["followersCount", "followers"]) === undefined) return null;
  const posts: SocialPost[] = arr(item, ["latestPosts", "posts"]).map((p) => ({
    url: str(p, ["url"]) ?? (str(p, ["shortCode", "shortcode"]) ? `https://www.instagram.com/p/${str(p, ["shortCode", "shortcode"])}/` : undefined),
    caption: str(p, ["caption"]),
    imageUrl: str(p, ["displayUrl", "imageUrl", "thumbnailUrl"]),
    timestamp: isoDate(at(p, "timestamp") ?? at(p, "takenAt")),
    commentsCount: num(p, ["commentsCount"]),
    likesCount: num(p, ["likesCount"]),
    comments: arr(p, ["latestComments", "comments"])
      .map((c) => (typeof c === "string" ? c : str(c, ["text"])))
      .filter((t): t is string => !!t),
    tagged: [
      ...usernames(arr(p, ["taggedUsers"])),
      ...usernames(arr(p, ["mentions"])),
      ...usernames(arr(p, ["coauthorProducers"])),
    ],
  }));
  return {
    platform: "instagram",
    handle,
    displayName: str(item, ["fullName", "full_name"]),
    bio: str(item, ["biography", "bio"]),
    category: str(item, ["businessCategoryName", "categoryName", "category"]),
    followers: num(item, ["followersCount", "followers"]),
    following: num(item, ["followsCount", "followingCount", "following"]),
    postsCount: num(item, ["postsCount", "mediaCount"]),
    isBusiness: bool(item, ["isBusinessAccount", "isProfessionalAccount"]),
    isPrivate: bool(item, ["private", "isPrivate"]),
    profilePicUrl: str(item, ["profilePicUrlHD", "profilePicUrl"]),
    externalUrls: [
      ...arr(item, ["externalUrls"]).map((l) => (typeof l === "string" ? l : str(l, ["url"]))),
      str(item, ["externalUrl"]),
    ].filter((x): x is string => !!x),
    businessEmail: str(item, ["businessEmail", "publicEmail", "email"]),
    businessPhone: str(item, ["businessPhoneNumber", "publicPhoneNumber", "phone"]),
    linkedPage: str(item, ["facebookPage", "fbPage"]),
    posts,
    related: usernames(arr(item, ["relatedProfiles"])),
  };
}

/** Commenter usernames on posts (supplier / big-account seeds). */
export async function instagramCommenters(postUrls: string[], perPost: number): Promise<{ handle: string; text: string }[]> {
  if (postUrls.length === 0) return [];
  const { apifyInstagramCommentsActor } = await getSetting("providers");
  const items = await runActor(apifyInstagramCommentsActor, { directUrls: postUrls, resultsLimit: perPost }, {
    operation: "instagram-commenters",
    maxItems: postUrls.length * perPost,
  });
  return items
    .map((i) => ({ handle: str(i, ["ownerUsername", "owner.username"])?.toLowerCase() ?? "", text: str(i, ["text"]) ?? "" }))
    .filter((c) => c.handle);
}

/** Post owners for hashtags (without #). */
export async function instagramHashtagOwners(hashtags: string[], limit: number): Promise<{ handle: string; text: string }[]> {
  const { apifyInstagramHashtagActor } = await getSetting("providers");
  const items = await runActor(apifyInstagramHashtagActor, { hashtags, resultsLimit: limit }, {
    operation: "instagram-hashtag",
    maxItems: limit,
  });
  return items
    .map((i) => ({ handle: str(i, ["ownerUsername", "owner.username"])?.toLowerCase() ?? "", text: str(i, ["caption"]) ?? "" }))
    .filter((c) => c.handle);
}
