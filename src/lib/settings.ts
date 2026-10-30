import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { JOB_NAMES, type JobName } from "@/lib/types";

/**
 * Everything editable from the dashboard's Settings page. Stored one key per
 * row in the `settings` table; missing keys fall back to these defaults.
 *
 * Templates use {{placeholders}}: firstName, businessName, demoUrl, niche,
 * city, senderName, senderCompany, senderEmail, senderWhatsapp, unsubscribeUrl.
 */
export const DEFAULT_SETTINGS = {
  sender: {
    name: "Hassan",
    company: "Kyne.dev",
    email: "hassan@kyne.dev",
    whatsapp: "+00 000 000 0000",
    website: "https://kyne.dev",
    phone: "",
  },
  emailTemplate: {
    subject: "I rebuilt {{businessName}}'s website (free demo inside)",
    body: `Hey {{firstName}},

Hassan here from Kyne.dev. I came across {{businessName}} and put together a redesigned version of your website using your own branding, so you can see what a refresh could look like.

Here's the demo website: {{demoUrl}}

It's live and works on mobile. No strings attached.

If you're interested, you can WhatsApp me on {{senderWhatsapp}} or just reply to this email.

Cheers,
{{senderName}}
{{senderCompany}} · {{senderEmail}}

Don't want to hear from me again? {{unsubscribeUrl}}`,
  },
  /** Shorter copy for contact forms (no unsubscribe link, fits message boxes). */
  formTemplate: {
    subject: "A redesigned website for {{businessName}}",
    body: `Hey, Hassan here from Kyne.dev. I put together a redesigned version of the {{businessName}} website using your own branding, so you can see what a refresh could look like.

Here's the demo website: {{demoUrl}}

If you're interested, you can WhatsApp me on {{senderWhatsapp}} or email me at {{senderEmail}}.

Thanks,
{{senderName}}`,
  },
  limits: {
    /** Max outreach messages per calendar day (UTC), across both channels. */
    dailyOutreachCap: 40,
    /** Leads handled per job run. */
    scrapeBatch: 10,
    buildBatch: 5,
    outreachBatch: 5,
    /** Prefer the contact form over email when both exist. */
    preferForm: true,
    /** Only send outreach between these local hours (worker's timezone). */
    sendWindowStartHour: 9,
    sendWindowEndHour: 17,
  },
  ai: {
    /** Have the AI write each lead's message; the templates above are the fallback. */
    personalizeMessages: true,
    /** Let the AI label unclear form fields, choose between forms and find contact pages. */
    assistForms: true,
    tone: "friendly, confident and brief; plain English, no hype or buzzwords",
    extraInstructions: "",
  },
  /** Disable individual jobs without stopping the worker. */
  jobsEnabled: Object.fromEntries(JOB_NAMES.map((j) => [j, true])) as Record<JobName, boolean>,
  /** Cron expression per job; empty = the registry default. The worker reloads these every minute. */
  schedules: {} as Partial<Record<JobName, string>>,

  /** Qualification and pacing for Instagram / Facebook leads. */
  social: {
    minFollowers: 300,
    maxFollowers: 250_000,
    /** Keep only accounts that posted within this many days (when the date is known). */
    maxDaysSinceLastPost: 7,
    postsToCheck: 10,
    /** Minimum "price?" / "how to order?" / "available?" comments across the checked posts. */
    painThreshold: 3,
    /** Reject when no comment text could be read (strict). Off = unknown pain passes. */
    requirePainData: false,
    rejectIfWebsite: true,
    useAi: true,
    minAiConfidence: 0.6,
    /** Add accounts that qualified leads tag, collab with or show as related. */
    lookalikes: true,
    /** Calling code used for local numbers in bios, e.g. 0300... -> 92300... */
    defaultDialCode: "92",
    enrichBatch: 20,
    qualifyBatch: 40,
    buildBatch: 5,
    draftBatch: 20,
    dailySendTarget: 40,
    followUpDays: 3,
    maxFollowUps: 1,
    claimMinutes: 30,
    pricePhrases: ["price", "prices", "pp", "rate", "how much", "cost", "kitne", "kitnay", "qeemat", "kimat", "pm price", "price plz", "price pls"],
    orderPhrases: ["how to order", "how can i order", "how do i order", "order kaise", "how to buy", "delivery", "cod", "inbox", "dm"],
    availablePhrases: ["available", "avail", "in stock", "stock?", "size", "still available", "restock"],
  },
  /** Draft copy per channel. {{handle}} {{name}} {{demoUrl}} {{niche}} {{senderName}} {{senderCompany}} {{senderWhatsapp}} {{senderEmail}} */
  socialTemplates: {
    whatsapp: `Hi! Saw a lot of people asking for prices on your recent posts, so I built you a store with all your pieces, prices and sizes, where they can order straight to your WhatsApp: {{demoUrl}}. It's free to look at, happy to set it up properly if you like it. {{senderName}}, {{senderCompany}}`,
    instagram: `Your {{niche}} looks amazing. I noticed people keep asking how to order, so I made you a page with your products, prices and an order button: {{demoUrl}}. Let me know if you'd want it live! {{senderName}}, {{senderCompany}}`,
    messenger: `Hi {{name}}! I noticed customers asking about prices and ordering on your posts, so I built you a simple store from your own posts: {{demoUrl}}. Free to look at, happy to set it up if you like it. {{senderName}}, {{senderCompany}}`,
    emailSubject: "I built {{name}} a store from your posts",
    email: `Hi {{name}},

{{senderName}} here from {{senderCompany}}. I saw a lot of people asking for prices and how to order on your posts, so I built you a store with your products where buyers can order straight away:

{{demoUrl}}

It's free to look at. If you like it, reply here or WhatsApp me on {{senderWhatsapp}}.

{{senderName}}`,
    followUp: `Hi again! Just checking you saw the store I made for you: {{demoUrl}}. Happy to change anything or set it up on your own name. {{senderName}}`,
  },
  /** Which third-party provider does each job (see src/providers). */
  providers: {
    /** Web search runs here first, then falls back through the other configured engines. */
    search: "searxng" as "duckduckgo" | "searxng" | "serper" | "serpapi" | "brave",
    /** Instagram profiles: graph (free official Business Discovery, business/creator accounts only), apify (paid credits) or direct (free logged-out fetch, low volume). */
    instagramProfiles: "apify" as "graph" | "apify" | "direct",
    /** Business Discovery calls per rolling hour (Meta allows ~200 per token). */
    graphHourlyLimit: 180,
    facebookPages: "direct" as "apify" | "direct",
    /** Apify actor ids. Swap for cheaper community actors; output is normalised loosely. */
    apifyInstagramProfileActor: "apify/instagram-profile-scraper",
    apifyInstagramCommentsActor: "apify/instagram-comment-scraper",
    apifyInstagramHashtagActor: "apify/instagram-hashtag-scraper",
    apifyFacebookPagesActor: "apify/facebook-pages-scraper",
    apifyAdLibraryActor: "curious_coder/facebook-ads-library-scraper",
    /** Jobs stop calling Apify once this month's spend reaches it. Free plan = $5/month. */
    apifyMonthlyBudgetUsd: 4.5,
    /** Search calls per calendar month (paid search APIs only). */
    searchMonthlyLimit: 900,
    /** SerpAPI free plan = 250 searches/month (search + Maps). */
    serpapiMonthlyLimit: 240,
    /** Seconds between direct (logged-out) profile fetches. */
    directDelaySeconds: 20,
    directDailyLimit: 60,
  },
  /** API keys entered in Settings; each falls back to the env variable of the same name. */
  providerKeys: {} as Record<string, string>,
};

export type Settings = typeof DEFAULT_SETTINGS;
export type SettingKey = keyof Settings;

export async function getSettings(): Promise<Settings> {
  const rows = await db.select().from(settings);
  const merged = structuredClone(DEFAULT_SETTINGS) as Record<string, unknown>;
  for (const row of rows) {
    const base = merged[row.key];
    merged[row.key] =
      base && typeof base === "object" && row.value && typeof row.value === "object"
        ? { ...base, ...(row.value as object) }
        : row.value;
  }
  return merged as Settings;
}

export async function getSetting<K extends SettingKey>(key: K): Promise<Settings[K]> {
  const [row] = await db.select().from(settings).where(inArray(settings.key, [key]));
  const base = DEFAULT_SETTINGS[key];
  return (row ? { ...base, ...(row.value as object) } : structuredClone(base)) as Settings[K];
}

export async function saveSetting<K extends SettingKey>(key: K, value: Settings[K]) {
  await db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
}

/** Replace {{key}} placeholders; unknown keys become empty strings. */
export function renderTemplate(template: string, vars: Record<string, string | null | undefined>) {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k] ?? "");
}
