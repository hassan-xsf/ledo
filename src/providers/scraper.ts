import type { SocialPost, SocialProfile } from "@/lib/types";
import { credential, ProviderLimitError, recordUsage } from "./config";
import { arr, at, bool, isoDate, num, str } from "./normalize";

/**
 * Our own scraper service (C:\Projects\social-scrapper, runs on the VM next to Ledo).
 * Own scraper service (social-scrapper); returns SocialProfile-shaped JSON.
 * HTTP 429 = blocked / circuit open -> ProviderLimitError (back off, don't reject leads).
 *
 * Keys: SCRAPER_SERVICE_URL (e.g. http://127.0.0.1:8790), SCRAPER_SERVICE_TOKEN.
 */

/** Why the scraper service can't be used, or null when it can. */
export async function scraperUnavailable(): Promise<string | null> {
  const [url, token] = await Promise.all([credential("SCRAPER_SERVICE_URL"), credential("SCRAPER_SERVICE_TOKEN")]);
  return url && token ? null : "SCRAPER_SERVICE_URL / SCRAPER_SERVICE_TOKEN are not set";
}

export async function scraperCall<T>(path: string, body: unknown, operation: string, units: (r: T) => number): Promise<T> {
  const [url, token] = await Promise.all([credential("SCRAPER_SERVICE_URL"), credential("SCRAPER_SERVICE_TOKEN")]);
  if (!url || !token) throw new ProviderLimitError("SCRAPER_SERVICE_URL / SCRAPER_SERVICE_TOKEN are not set");
  let res: Response;
  try {
    res = await fetch(`${url.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(300_000),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    await recordUsage("scraper", operation, { units: 0, ok: false, detail });
    throw new ProviderLimitError(`Scraper service unreachable: ${detail}`);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  const ok = res.ok;
  await recordUsage("scraper", operation, { units: ok ? units(data) : 0, ok, detail: ok ? `HTTP ${res.status}` : `HTTP ${res.status}: ${data.error ?? ""}` });
  if (res.status === 429 || res.status === 401 || res.status >= 500) throw new ProviderLimitError(`Scraper ${operation}: ${data.error ?? `HTTP ${res.status}`}`);
  if (!ok) throw new Error(`Scraper ${operation} HTTP ${res.status}: ${data.error ?? ""}`);
  return data;
}

/** Service profile JSON -> SocialProfile (it already uses our field names; this just enforces the shape). */
export function profileFromScraper(u: unknown): SocialProfile | null {
  const handle = str(u, ["handle"])?.toLowerCase();
  const platform = str(u, ["platform"]);
  if (!handle || (platform !== "instagram" && platform !== "facebook")) return null;
  const posts: SocialPost[] = arr(u, ["posts"]).map((p) => ({
    url: str(p, ["url"]),
    caption: str(p, ["caption"]),
    imageUrl: str(p, ["imageUrl"]),
    timestamp: isoDate(at(p, "timestamp")),
    commentsCount: num(p, ["commentsCount"]),
    likesCount: num(p, ["likesCount"]),
    comments: arr(p, ["comments"]).filter((c): c is string => typeof c === "string"),
    tagged: arr(p, ["tagged"]).filter((c): c is string => typeof c === "string"),
  }));
  return {
    platform,
    handle,
    displayName: str(u, ["displayName"]),
    bio: str(u, ["bio"]),
    category: str(u, ["category"]),
    followers: num(u, ["followers"]),
    following: num(u, ["following"]),
    postsCount: num(u, ["postsCount"]),
    isBusiness: bool(u, ["isBusiness"]),
    isPrivate: bool(u, ["isPrivate"]),
    profilePicUrl: str(u, ["profilePicUrl"]),
    externalUrls: arr(u, ["externalUrls"]).filter((x): x is string => typeof x === "string" && !!x),
    businessEmail: str(u, ["businessEmail"]),
    businessPhone: str(u, ["businessPhone"]),
    linkedPage: str(u, ["linkedPage"]),
    runningAds: bool(u, ["runningAds"]) || undefined,
    posts,
    related: arr(u, ["related"]).filter((x): x is string => typeof x === "string"),
  };
}

/** Batch call with Ledo's map contract: null = gone, missing = not fetched this time. */
export async function scraperProfiles(path: string, key: string, handles: string[], operation: string): Promise<Map<string, SocialProfile | null>> {
  const { profiles } = await scraperCall<{ profiles: Record<string, unknown> }>(path, { [key]: handles }, operation, (r) =>
    Object.keys(r.profiles ?? {}).length,
  );
  const out = new Map<string, SocialProfile | null>();
  for (const h of handles) {
    if (!(h in (profiles ?? {}))) continue;
    if (profiles[h] === null) {
      out.set(h, null);
      continue;
    }
    const p = profileFromScraper(profiles[h]);
    if (p) out.set(h, { ...p, handle: h }); // malformed = not fetched, retried later
  }
  return out;
}
