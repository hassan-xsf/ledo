import { credential, usageSince, type UsageTotals } from "./config";

/**
 * Every external service Ledo talks to, for Settings → Providers. Keys can be
 * entered there (stored in settings.providerKeys) or set in .env.
 */

export interface ProviderKey {
  name: string;
  label: string;
  secret: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  usedFor: string;
  cost: string;
  signup?: string;
  /** Keys editable in Settings. Env-only providers list none. */
  keys: ProviderKey[];
  /** Env variables that configure it (shown for env-only providers). */
  env?: string[];
  /** provider_usage ids whose spend/calls belong to this provider. */
  usageIds: string[];
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "ai",
    name: "In-house AI (TheFreeLLM)",
    usedFor: "Qualifying accounts (real seller? niche, products, prices), writing drafts, form help",
    cost: "Free: own Cloudflare worker rotating free Groq/Gemini/Mistral/... models",
    keys: [],
    env: ["AI_ENDPOINT", "FREE_LLM_TOKEN", "AI_FALLBACK_ENDPOINT", "AI_FALLBACK_TOKEN", "AI_MOCK"],
    usageIds: [],
  },
  {
    id: "duckduckgo",
    name: "DuckDuckGo HTML",
    usedFor: "Search-engine discovery (site:instagram.com \"DM to order\" …)",
    cost: "Free, no key. Blocks bursts; keep schedules gentle",
    keys: [],
    usageIds: ["duckduckgo"],
  },
  {
    id: "searxng",
    name: "SearXNG (self-hosted)",
    usedFor: "Search-engine discovery, unlimited",
    cost: "Free. Run it on the Oracle VM; enable the json format",
    signup: "https://docs.searxng.org",
    keys: [{ name: "SEARXNG_URL", label: "Instance URL", secret: false }],
    usageIds: ["searxng"],
  },
  {
    id: "serper",
    name: "Serper.dev",
    usedFor: "Google search + Google Maps (website-lead campaigns, tried first)",
    cost: "2,500 free credits once, then paid",
    signup: "https://serper.dev",
    keys: [{ name: "SERPER_API_KEY", label: "API keys (comma separated, rotated)", secret: true }],
    usageIds: ["serper"],
  },
  {
    id: "serpapi",
    name: "SerpAPI",
    usedFor: "Google search + Google Maps fallback (tried second)",
    cost: "250 free searches a month, no card",
    signup: "https://serpapi.com",
    keys: [{ name: "SERPAPI_KEY", label: "API key", secret: true }],
    usageIds: ["serpapi"],
  },
  {
    id: "brave",
    name: "Brave Search API",
    usedFor: "Search-engine discovery",
    cost: "$5 free credit a month (≈1,000 queries), card required",
    signup: "https://brave.com/search/api/",
    keys: [{ name: "BRAVE_API_KEY", label: "Subscription token", secret: true }],
    usageIds: ["brave"],
  },
  {
    id: "scraper",
    name: "Own scraper service",
    usedFor: "Instagram profiles, hashtags; Facebook Pages; Ad Library",
    cost: "Free, self-hosted on the VM (social-scrapper)",
    keys: [
      { name: "SCRAPER_SERVICE_URL", label: "Service URL (http://127.0.0.1:8790)", secret: false },
      { name: "SCRAPER_SERVICE_TOKEN", label: "Bearer token", secret: true },
    ],
    usageIds: ["scraper"],
  },
  {
    id: "instagram_graph",
    name: "Instagram Graph API (Business Discovery)",
    usedFor: "Instagram profiles and recent posts of business/creator accounts",
    cost: "Free, ~200 lookups an hour. Needs your own IG business account linked to a Facebook Page + a Meta app",
    signup: "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery",
    keys: [
      { name: "IG_GRAPH_TOKEN", label: "Access token", secret: true },
      { name: "IG_GRAPH_USER_ID", label: "Your IG business account id", secret: false },
    ],
    usageIds: ["instagram-graph"],
  },
  {
    id: "direct",
    name: "Direct logged-out fetch",
    usedFor: "Instagram profiles and Facebook Pages, low volume",
    cost: "Free. Paced and capped per day; may get IP rate limited",
    keys: [],
    usageIds: ["instagram-direct", "facebook-direct"],
  },
  {
    id: "google_places",
    name: "Google Places API (New)",
    usedFor: "Website-lead discovery, last resort after Serper and SerpAPI",
    cost: "Monthly free usage from Google, card required",
    signup: "https://console.cloud.google.com/apis/library/places.googleapis.com",
    keys: [],
    env: ["GOOGLE_PLACES_API_KEY"],
    usageIds: [],
  },
  {
    id: "hnotis",
    name: "hNotis",
    usedFor: "Push notification when daily sending starts and ends",
    cost: "Free (own service)",
    keys: [{ name: "HNOTIS_PASSWORD", label: "Password", secret: true }],
    usageIds: [],
  },
  {
    id: "smtp",
    name: "Email (Resend SMTP)",
    usedFor: "Email outreach and the social email fallback",
    cost: "Resend free: 3,000 emails/month, 100/day",
    signup: "https://resend.com",
    keys: [],
    env: ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "MAIL_FROM"],
    usageIds: [],
  },
  {
    id: "builder",
    name: "Kyne website builder",
    usedFor: "Demo sites and stores",
    cost: "Own service",
    keys: [],
    env: ["BUILDER_API_URL", "BUILDER_API_KEY", "BUILDER_MOCK"],
    usageIds: [],
  },
];

export interface ProviderStatus extends ProviderInfo {
  configured: boolean;
  /** Masked key values, by key name. */
  masked: Record<string, string>;
  month: UsageTotals;
}

function mask(value: string, secret: boolean): string {
  if (!value) return "";
  return secret ? `${value.slice(0, 4)}…${value.slice(-3)}` : value;
}

export async function providerStatuses(): Promise<ProviderStatus[]> {
  return Promise.all(
    PROVIDERS.map(async (p) => {
      const values = await Promise.all(p.keys.map((k) => credential(k.name)));
      const usage = await Promise.all(p.usageIds.map((id) => usageSince(id)));
      const month = usage.reduce((a, u) => ({ calls: a.calls + u.calls, units: a.units + u.units, costUsd: a.costUsd + u.costUsd }), {
        calls: 0,
        units: 0,
        costUsd: 0,
      });
      const envSet = (p.env ?? []).some((e) => process.env[e]?.trim());
      return {
        ...p,
        configured: p.keys.length ? values.every(Boolean) : p.env ? envSet : true,
        masked: Object.fromEntries(p.keys.map((k, i) => [k.name, mask(values[i], k.secret)])),
        month,
      };
    }),
  );
}
