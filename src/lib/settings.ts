import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import type { JobName } from "@/lib/types";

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
  jobsEnabled: {
    discover: true,
    scrape: true,
    build: true,
    "build-poll": true,
    outreach: true,
  } as Record<JobName, boolean>,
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
