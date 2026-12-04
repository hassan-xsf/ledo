import { normalizeDomain } from "@/lib/pipeline/leads";

/**
 * Hosts that aren't the business's own website: social profiles, directories,
 * link-in-bio pages and free site-builder placeholders.
 */
export const BLOCKED_HOSTS = [
  "facebook.com",
  "fb.com",
  "fb.me",
  "instagram.com",
  "twitter.com",
  "x.com",
  "linkedin.com",
  "youtube.com",
  "tiktok.com",
  "pinterest.com",
  "yelp.com",
  "google.com",
  "sites.google.com",
  "goo.gl",
  "g.page",
  "business.site",
  "linktr.ee",
  "linktree.com",
  "beacons.ai",
  "nextdoor.com",
  "angi.com",
  "angieslist.com",
  "homeadvisor.com",
  "thumbtack.com",
  "houzz.com",
  "porch.com",
  "bark.com",
  "yellowpages.com",
  "yp.com",
  "bbb.org",
  "mapquest.com",
  "manta.com",
  "bizapedia.com",
  "chamberofcommerce.com",
  "networx.com",
  "lawnstarter.com",
  "yourgreenpal.com",
  "lawnlove.com",
  "homeguide.com",
  "expertise.com",
  "taskrabbit.com",
  "craigslist.org",
  "wixsite.com",
  "weebly.com",
  "godaddysites.com",
  "square.site",
  "carrd.co",
  "webflow.io",
  "wordpress.com",
  "blogspot.com",
  "squarespace.com",
  "jobber.com",
  "getjobber.com",
  "housecallpro.com", "microsoft.com", "thespruce.com", "dwgmodels.com", "brightview.com", "trugreen.com", "lawndoctor.com", "davey.com", "homedepot.com", "lowes.com", "forbes.com", "bobvila.com", "thisoldhouse.com", "wikipedia.org", "reddit.com", "amazon.com", "bing.com", "duckduckgo.com",
  // Hosting, link wrappers and blog farms: never a business's own site.
  "outlook.com", "time.is", "vercel.com", "vercel.app", "netlify.app", "herokuapp.com", "github.io", "core.windows.net", "amazonaws.com", "cloudfront.net", "widblog.com",
];

/** True if the host is (a subdomain of) a blocked host. */
export function isBlockedHost(domain: string): boolean {
  return BLOCKED_HOSTS.some((h) => domain === h || domain.endsWith(`.${h}`));
}

/** Clean website URL (https, no tracking params or hash) or null if it's not usable. */
export function cleanWebsiteUrl(raw: string | null | undefined): { url: string; domain: string } | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_|gclid|fbclid|y_source|msclkid)/i.test(key)) u.searchParams.delete(key);
  }
  u.hash = "";
  const domain = normalizeDomain(u.toString());
  if (!domain || isBlockedHost(domain)) return null;
  return { url: u.toString(), domain };
}
