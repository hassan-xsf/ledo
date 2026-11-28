import { isBlockedHost } from "@/lib/discovery/filters";
import { normalizeDomain } from "@/lib/pipeline/leads";
import type { Settings } from "@/lib/settings";
import type { BioLinkType, PainSignals, SocialChannel, SocialPost } from "@/lib/types";

/** Pure qualification signals. Checked by signals.check.ts. */

const HOSTS: [BioLinkType, RegExp][] = [
  ["whatsapp", /(^|\.)(wa\.me|whatsapp\.com|wa\.link)$/],
  ["form", /(^|\.)(forms\.gle|docs\.google\.com|forms\.office\.com|typeform\.com|jotform\.com|tally\.so|wufoo\.com)$/],
  [
    "link_in_bio",
    /(^|\.)(linktr\.ee|linktree\.com|beacons\.ai|bio\.link|linkin\.bio|lnk\.bio|taplink\.cc|taplink\.at|campsite\.bio|solo\.to|msha\.ke|linkr\.bio|hoo\.be|snipfeed\.co|allmylinks\.com|direct\.me|tap\.bio|komi\.io|linkbio\.co|heylink\.me|bio\.site|link\.me)$/,
  ],
  [
    "marketplace",
    /(^|\.)(daraz\.(pk|lk|com\.bd|com\.np)|etsy\.com|amazon\.[a-z.]+|shopee\.[a-z.]+|lazada\.[a-z.]+|ebay\.[a-z.]+|noon\.com|flipkart\.com|aliexpress\.com|tokopedia\.com|meesho\.com|olx\.[a-z.]+|jumia\.[a-z.]+)$/,
  ],
  [
    "social",
    /(^|\.)(facebook\.com|fb\.me|fb\.com|m\.me|instagram\.com|ig\.me|tiktok\.com|youtube\.com|youtu\.be|twitter\.com|x\.com|pinterest\.[a-z.]+|threads\.net|snapchat\.com|t\.me|telegram\.me)$/,
  ],
];

/** Display priority when several links exist (a real website always wins). */
const PRIORITY: BioLinkType[] = ["website", "form", "marketplace", "link_in_bio", "whatsapp", "social", "none"];

export function linkTypeOf(url: string): BioLinkType {
  const host = normalizeDomain(url);
  if (!host) return "none";
  for (const [type, re] of HOSTS) if (re.test(host)) return type;
  // Directories and free-builder subdomains (wixsite, carrd…) are not a real website.
  return isBlockedHost(host) ? "link_in_bio" : "website";
}

export function classifyLinks(urls: string[]): BioLinkType {
  const types = new Set(urls.map(linkTypeOf));
  return PRIORITY.find((t) => types.has(t)) ?? "none";
}

/** "0300-1234567" + "92" -> "923001234567". Null unless 10-15 digits. */
export function normalizePhone(raw: string, dialCode: string): string | null {
  const plus = raw.trim().startsWith("+");
  let d = raw.replace(/\D/g, "");
  if (!plus) {
    if (d.startsWith("00")) d = d.slice(2);
    else if (d.startsWith("0")) d = `${dialCode.replace(/\D/g, "")}${d.slice(1)}`;
  }
  return d.length >= 10 && d.length <= 15 ? d : null;
}

const WA_HINT = /whats\s?app|\bwa\b|📲|💬|☎|📞|📱|order (?:on|via|at)/i;

/** WhatsApp number the seller advertises: wa.me links first, then a number next to a WhatsApp hint in the bio. */
export function extractWhatsapp(bio: string | null | undefined, urls: string[], dialCode: string, businessPhone?: string | null): string | null {
  for (const url of urls) {
    const m = /(?:wa\.me\/|phone=)(\+?\d{8,15})/.exec(url);
    if (m) return normalizePhone(m[1].startsWith("+") ? m[1] : `+${m[1]}`, dialCode);
  }
  const text = bio ?? "";
  if (!WA_HINT.test(text)) return null;
  for (const m of text.matchAll(/\+?\d[\d\s\-().]{8,18}\d/g)) {
    const n = normalizePhone(m[0], dialCode);
    if (n) return n;
  }
  return businessPhone && /whats\s?app/i.test(text) ? normalizePhone(businessPhone, dialCode) : null;
}

function phraseRegex(phrases: string[]): RegExp | null {
  const parts = phrases
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return parts.length ? new RegExp(`(^|[^\\p{L}\\p{N}])(${parts.join("|")})(?=$|[^\\p{L}\\p{N}])`, "iu") : null;
}

/** Count "price?", "how to order?", "available?" comments across the checked posts. */
export function painSignals(
  posts: SocialPost[],
  cfg: Pick<Settings["social"], "postsToCheck" | "pricePhrases" | "orderPhrases" | "availablePhrases">,
): PainSignals {
  const res = {
    price: phraseRegex(cfg.pricePhrases),
    order: phraseRegex(cfg.orderPhrases),
    available: phraseRegex(cfg.availablePhrases),
  };
  const out: PainSignals = { price: 0, order: 0, available: 0, examples: [], checked: 0 };
  for (const post of sortedPosts(posts).slice(0, cfg.postsToCheck)) {
    for (const raw of post.comments) {
      const c = raw.trim();
      if (!c) continue;
      out.checked++;
      let hit = false;
      for (const key of ["price", "order", "available"] as const) {
        if (res[key]?.test(c)) {
          out[key]++;
          hit = true;
        }
      }
      if (hit && out.examples.length < 4) out.examples.push(c.slice(0, 120));
    }
  }
  return out;
}

/** Comments that asked at least one buying question (a comment with two kinds counts twice; fine for a threshold). */
export function painScore(p: PainSignals): number | null {
  return p.checked ? p.price + p.order + p.available : null;
}

/** Advertisers already pay for marketing, so they skip the follower minimum. */
export function isAdvertiser(lead: { runningAds?: boolean | null; foundVia?: string | null }): boolean {
  return !!lead.runningAds || !!lead.foundVia?.startsWith("ad library");
}

/** Newest first; pinned old posts don't hide recent activity. */
export function sortedPosts(posts: SocialPost[]): SocialPost[] {
  return [...posts].sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""));
}

export function lastPostAt(posts: SocialPost[]): Date | null {
  const ts = sortedPosts(posts)[0]?.timestamp;
  return ts ? new Date(ts) : null;
}

/**
 * WhatsApp when the seller advertises a number; Messenger for an active
 * Facebook Page; Instagram DM otherwise; email only as the last resort.
 */
export function chooseChannel(lead: {
  platform: "instagram" | "facebook";
  whatsapp?: string | null;
  facebookPage?: string | null;
  runningAds?: boolean | null;
  businessEmail?: string | null;
}): SocialChannel {
  if (lead.whatsapp) return "whatsapp";
  if (lead.platform === "facebook") return "messenger";
  if (lead.facebookPage && lead.runningAds) return "messenger";
  if (lead.platform === "instagram") return "instagram";
  return lead.businessEmail ? "email" : "instagram";
}

// Hassan: Indian businesses don't pay. "\bindia\b" leaves Indiana / Indian Trail (US) alone.
const INDIA_PLACE =
  /\bindia\b|\bbharat\b|\b(bihar|uttar pradesh|maharashtra|gujarat|rajasthan|kerala|tamil ?nadu|karnataka|telangana|andhra pradesh|west bengal|chhattisgarh|jharkhand|odisha|haryana|himachal|madhya pradesh|new delhi|delhi ncr|mumbai|bengaluru|bangalore|kolkata|chennai|ahmedabad|varanasi|noida|gurgaon|gurugram)\b/i;

type CountryHints = { businessPhone?: string | null; whatsapp?: string | null; bio?: string | null; displayName?: string | null };

/** Why this account looks Indian (phone, ₹ prices, place names), or null. */
export function indianReason(lead: CountryHints): string | null {
  const phone = [lead.businessPhone, lead.whatsapp].map((p) => (p ?? "").replace(/\D/g, "")).find((d) => /^91\d{10}$/.test(d));
  if (phone) return "Indian phone number (+91)";
  const text = `${lead.displayName ?? ""} ${lead.bio ?? ""}`;
  if (/₹|\binr\b/i.test(text)) return "prices in rupees (₹)";
  if (INDIA_PLACE.test(text)) return "bio says India";
  return null;
}

/** Hassan: only countries that can afford a website. ISO 3166 alpha-2. */
export const TARGET_COUNTRIES = ["US", "CA", "GB", "AU", "AE"];
// shortcut: +1 also covers the Caribbean; fine while sources search US/CA, add an area-code check if they show up.
const TARGET_DIAL = /^(1|44|61|971)/;

/** true = phone is from a target country, false = from elsewhere, null = no number with a country code. */
export function phoneInTarget(lead: CountryHints): boolean | null {
  const phone = lead.businessPhone?.trim().startsWith("+") ? lead.businessPhone.replace(/\D/g, "") : "";
  // A bare 10-digit WhatsApp number from a bio may have no country code, so it says nothing.
  const wa = (lead.whatsapp ?? "").replace(/\D/g, "");
  const d = phone || (wa.length >= 11 ? wa : "");
  return d ? TARGET_DIAL.test(d) : null;
}

/**
 * Why this account is outside the target countries, or null. Without `aiCountry` (before the AI pass) only hard
 * evidence rejects; with it, the AI's country decides and an unknown country passes only on a target phone number.
 */
export function countryReject(lead: CountryHints, aiCountry?: string): string | null {
  const indian = indianReason(lead);
  if (indian) return `India (${indian})`;
  const phone = phoneInTarget(lead);
  if (phone === false) return "phone number outside US/CA/UK/AU/UAE";
  if (aiCountry === undefined) return null;
  const c = aiCountry.trim().toUpperCase().replace(/^UK$/, "GB");
  if (c) return TARGET_COUNTRIES.includes(c) ? null : `country ${c}, not US/CA/UK/AU/UAE`;
  return phone ? null : "country unknown";
}
