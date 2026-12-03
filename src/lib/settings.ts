import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { JOB_NAMES, type BuilderTheme, type JobName, type Niche } from "@/lib/types";

export { BUILDER_THEMES, type BuilderTheme, type Niche } from "@/lib/types";

/**
 * Everything editable from the dashboard's Settings page. Stored one key per
 * row in the `settings` table; missing keys fall back to these defaults.
 *
 * Templates use {{placeholders}}: firstName, businessName, demoUrl, niche,
 * city, senderName, senderCompany, senderEmail, senderWhatsapp, unsubscribeUrl.
 */
export const DEFAULT_SETTINGS = {
  /**
   * What outreach sells. "products": our tools (quotes.kyne.dev + posts.kyne.dev), no demo is built and each lead gets
   * pitch A or B (src/lib/offer.ts). "websites": the old flow, a demo site built per lead and the templates below.
   * Placeholders: {{firstName}} ("there" if unknown), {{niche}}, {{reply}} (per channel), {{businessName}}, {{senderName}}.
   */
  offer: {
    mode: "products" as "products" | "websites",
    /** Subject for contact forms and email. */
    subject: "{{businessName}}, quote replies and job posts",
    pitchA: `Hi {{firstName}}, I've contacted a lot of {{niche}} companies through their website forms, and most replies came days later or never. Every slow reply is a customer who books someone else. So I built a tool that sends the quote in minutes and follows up until they answer. Here's a demo: https://quotes.kyne.dev

Another thing I noticed is most service companies haven't added a new job to their website or Instagram in months, and it costs them trust and people forget about them. So I built a second tool that posts every finished job for you, straight from WhatsApp in a couple of seconds: https://posts.kyne.dev

If either one looks useful, or you want something custom, just {{reply}}.
{{senderName}}`,
    pitchB: `Hi {{firstName}}, two things I keep seeing with {{niche}} companies:

1. Quote requests get answered late or never. I built a tool that answers and follows up for you: https://quotes.kyne.dev
2. The website and Instagram stop showing new work. I built a tool that posts every finished job from WhatsApp: https://posts.kyne.dev

If either looks useful, or you want something custom, just {{reply}}.
{{senderName}}`,
    /** Facebook leads: a short public comment on their latest post. {{hook}} = the AI's "Great work on ..." line. */
    comment: `{{hook}} I built a tool that posts every finished job to your website and Instagram straight from WhatsApp: https://posts.kyne.dev Want the details?`,
    /** The one social follow-up. */
    followUp: `Hi again! Just checking you saw the two tools I sent:
https://quotes.kyne.dev
https://posts.kyne.dev

Happy to answer anything, or build something custom.

{{senderName}}`,
  },
  sender: {
    name: "Hassan",
    company: "Kyne.dev",
    email: "hello@kyne.dev",
    whatsapp: "+00 000 000 0000",
    website: "https://kyne.dev",
    phone: "",
  },
  emailTemplate: {
    subject: "Redesigned website for {{businessName}}",
    body: `Hey {{firstName}},

{{senderName}} here from {{senderCompany}}. I was looking at the {{businessName}} website and put together a redesigned version, built from your services, business details and reviews.

Here it is: {{demoUrl}}

It's live and works well on phones. If text or WhatsApp is easier than email, send me your number and I'll message you there.

Would you like me to set it up as your new site?

Thanks,
{{senderName}}
{{senderCompany}}

Don't want to hear from me again? {{unsubscribeUrl}}`,
  },
  /** Shorter copy for contact forms (no unsubscribe link, fits message boxes). */
  formTemplate: {
    subject: "{{businessName}}, new website to look at",
    body: `Hi {{businessName}} team,

I'm {{senderName}} from {{senderCompany}}. I built a new website for {{businessName}} from your services and reviews, laid out so a customer on their phone sees what you do and how to reach you right away.

It's live here: {{demoUrl}}

You can reach me at {{senderEmail}}. If text or WhatsApp is easier, leave your number and I'll message you there.

Want me to set it up as your new site?

{{senderName}}`,
  },
  /**
   * The one follow-up after a lead really opens their demo. Email goes in the first email's thread ("Re: <its subject>";
   * this subject is used when there wasn't one). `social` is the extension draft for Instagram / Facebook leads.
   */
  followUpTemplate: {
    subject: "Your {{businessName}} demo",
    body: `Hi {{firstName}},

Following up on the new {{businessName}} website I sent over: {{demoUrl}}

If anything about it isn't right (the colors, the photos, the wording), just reply and tell me what to change and I'll fix it.

Want me to set it up as your new site?

{{senderName}}
{{senderCompany}}

Don't want to hear from me again? {{unsubscribeUrl}}`,
    social: `Hi! Just following up on the site I made you: {{demoUrl}}

If anything's off, tell me and I'll change it. Or want me to set it up for you?`,
  },
  limits: {
    /** Max outreach messages per calendar day (UTC), across both channels. */
    dailyOutreachCap: 40,
    /** Max emails per UTC day (scheduled sends). Contact forms are only limited by dailyOutreachCap. */
    dailyEmailCap: 20,
    /** Leads handled per job run. */
    scrapeBatch: 10,
    buildBatch: 5,
    outreachBatch: 10,
    /** Prefer the contact form over email when both exist. */
    preferForm: true,
    /** Let the scheduled outreach job submit contact forms / send emails on its own. Off = only a person's Send does. */
    autoForm: false,
    autoEmail: false,
    /** Email channel on/off. Off: forms only; leads with just an email are never built or contacted, and nothing is emailed. */
    useEmail: false,
    /** Only send outreach between these local hours (worker's timezone). */
    sendWindowStartHour: 9,
    sendWindowEndHour: 17,
    /** Build job disqualifies qualified leads whose site audit scored below this (0 = off; unaudited leads always build). */
    minSiteScore: 0,
  },
  /**
   * Niches Ledo targets, each with the Kyne Studio theme family that builds it.
   * Campaigns (manual and AI), discovery and social qualification stick to this
   * list. Add a row once the builder supports a niche.
   */
  niches: {
    list: [
      // Home services first: list[0] is the fallback theme for an unknown niche.
      ...["hvac", "heating and air conditioning", "furnace repair", "ac repair", "plumbing", "water heater repair", "drain cleaning", "electrician", "roofing"].map(
        (name): Niche => ({ name, theme: "home", website: true, social: false }),
      ),
      // Paused 2026-11 (off-season, no replies); switch website back on to resume.
      ...["landscaping", "lawn care", "tree service", "hardscaping", "irrigation", "garden maintenance", "yard cleanup", "artificial turf"].map(
        (name): Niche => ({ name, theme: "landscaping", website: false, social: true }),
      ),
    ],
  },
  /** Website-lead discovery. Volume first: deep pagination, AI keeps the campaign list full. */
  discovery: {
    /** Skip businesses on the first N Maps result pages: they already rank well, so they need us least. */
    skipTopPages: 2,
    /** Google Maps result pages per campaign per run (20 places each). */
    pagesPerRun: 10,
    /** Scheduled runs take the campaigns that waited longest. */
    campaignsPerRun: 5,
    /** Ask the AI for new campaigns when fewer than minActiveCampaigns are active. */
    autoCampaigns: true,
    minActiveCampaigns: 10,
    ideasPerBatch: 10,
    /** Try free web search (SearXNG) before the paid Maps quotas. Off = Maps first, web search once they run out. */
    webFirst: false,
  },
  ai: {
    /** Have the AI write each lead's message; the templates above are the fallback. */
    personalizeMessages: true,
    /** Let the AI label unclear form fields, choose between forms and find contact pages. */
    assistForms: true,
    tone: "friendly, confident and brief; plain English, no hype or buzzwords",
    extraInstructions: "",
  },
  /** Chrome extension (EXTENSION.md). Off = every extension call is refused, for everyone. */
  extension: { enabled: true },
  /** Disable individual jobs without stopping the worker. */
  jobsEnabled: Object.fromEntries(JOB_NAMES.map((j) => [j, true])) as Record<JobName, boolean>,
  /** Cron expression per job; empty = the registry default. The worker reloads these every minute. */
  schedules: {} as Partial<Record<JobName, string>>,
  /** Inbox job cursor per mailbox: last INBOX UID read, valid while the mailbox's UIDVALIDITY matches. */
  inbox: {} as Record<string, { uidValidity: string; lastUid: number }>,

  /** Qualification and pacing for Instagram / Facebook leads. */
  social: {
    minFollowers: 2000,
    maxFollowers: 2_000_000,
    /** Keep only accounts that posted within this many days (when the date is known). */
    maxDaysSinceLastPost: 7,
    postsToCheck: 10,
    /** Minimum "price?" / "how to order?" / "available?" comments across the checked posts. */
    painThreshold: 3,
    /** Reject when no comment text could be read (strict). Off = unknown pain passes. */
    requirePainData: false,
    /** Off: volume first, we build a new site even when they have one. */
    rejectIfWebsite: false,
    useAi: true,
    minAiConfidence: 0.6,
    /** Add accounts that qualified leads tag, collab with or show as related. */
    lookalikes: false,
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
    whatsapp: `Hi!

Saw a lot of people asking for prices on your recent posts, so I built you a store with all your pieces, prices and sizes, where they can order straight to your WhatsApp:
{{demoUrl}}

It's already live, so have a look anytime. If you want to talk further, or need anything technical like a website or automation, just reply here.

{{senderName}}, {{senderCompany}}`,
    instagram: `Hey!

Your {{niche}} looks amazing. I noticed people keep asking how to order, so I made you a page with your products, prices and an order button:
{{demoUrl}}

It's already live, so have a look anytime. If you want to talk further, or need anything technical like a website or automation, just reply here.

{{senderName}}, {{senderCompany}}`,
    /** Facebook: posted as a public comment on their latest post, so no greeting, sign-off, phone or pricing. */
    facebookComment: `Great work on your recent posts! I made you a free demo website from them: {{demoUrl}} Want me to send over the details?`,
    emailSubject: "I built {{name}} a store from your posts",
    email: `Hi {{name}},

{{senderName}} here from {{senderCompany}}. I saw a lot of people asking for prices and how to order on your posts, so I built you a store with your products where buyers can order straight away:

{{demoUrl}}

It's already live, so have a look anytime. If you want to talk further, or need anything technical like a website or automation, reply here or WhatsApp me on {{senderWhatsapp}}.

{{senderName}}`,
    followUp: `Hi again!

Just checking you saw the store I made for you:
{{demoUrl}}

Happy to change anything or set it up on your own name.

{{senderName}}`,
  },
  /** Which third-party provider does each job (see src/providers). */
  providers: {
    /** Web search runs here first, then falls back through the other configured engines. */
    search: "searxng" as "duckduckgo" | "searxng" | "serper" | "serpapi" | "brave",
    /** Instagram profiles: custom (own scraper service), graph (free official Business Discovery, business/creator accounts only) or direct (free logged-out fetch, low volume). */
    instagramProfiles: "custom" as "graph" | "direct" | "custom",
    /** Business Discovery calls per rolling hour (Meta allows ~200 per token). */
    graphHourlyLimit: 180,
    facebookPages: "custom" as "direct" | "custom",
    /** Serper / Brave calls per calendar month (web + Maps). Serper Maps is paced to last the whole month. 2 Serper keys = 5,000. */
    searchMonthlyLimit: 5000,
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

export function nicheNames(niches: Settings["niches"], kind: "website" | "social"): string[] {
  return niches.list.filter((n) => n[kind]).map((n) => n.name);
}

/** Theme family for a lead's niche: exact match, then a partial one ("Landscaping & design"), then the first niche of that kind. */
export function themeFor(niches: Settings["niches"], niche: string | null | undefined, kind: "website" | "social"): BuilderTheme | null {
  const list = niches.list.filter((n) => n[kind]);
  const v = (niche ?? "").trim().toLowerCase();
  const hit = list.find((n) => n.name === v) ?? (v ? list.find((n) => v.includes(n.name) || n.name.includes(v)) : undefined) ?? list[0];
  return hit?.theme ?? null;
}

/** Replace {{key}} placeholders; unknown keys become empty strings. */
export function renderTemplate(template: string, vars: Record<string, string | null | undefined>) {
  return stripDashes(template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k] ?? ""));
}

/**
 * Messages never contain em/en dashes or a spaced hyphen (they read as AI-written): "great work — thanks" -> "great work, thanks".
 * Hyphens inside words and links ("tri-county", "foo-demo.kyne.dev") stay.
 */
export function stripDashes(text: string): string {
  return text.replace(/[ \t]*[—–][ \t]*/g, ", ").replace(/[ \t]+-[ \t]+/g, ", ").replace(/,\s*,/g, ",").replace(/,([.!?])/g, "$1").replace(/([.!?]),/g, "$1");
}
