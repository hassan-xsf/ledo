import { z } from "zod";

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? fallback : v === "true" || v === "1"));

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().default("http://localhost:3000"),
  CRON_SECRET: z.string().default(""),
  ADMIN_USER: z.string().default("admin"),
  ADMIN_PASSWORD: z.string().default(""),

  GOOGLE_PLACES_API_KEY: z.string().default(""),
  // A bot UA gets sockets dropped or 520s from many small-business hosts; a browser UA gets the page.
  SCRAPER_USER_AGENT: z.string().default("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"),
  SCRAPER_TIMEOUT_MS: z.coerce.number().default(15000),
  SCRAPER_MAX_PAGES: z.coerce.number().default(6),

  BUILDER_API_URL: z.string().default(""),
  BUILDER_API_KEY: z.string().default(""),
  BUILDER_STATUS_URL: z.string().default(""),
  BUILDER_WEBHOOK_SECRET: z.string().default(""),
  DEMO_BASE_DOMAIN: z.string().default("kyne.dev"),
  BUILDER_MOCK: bool(false),

  OUTREACH_DRY_RUN: bool(true),
  SMTP_HOST: z.string().default(""),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: bool(false),
  SMTP_USER: z.string().default(""),
  SMTP_PASS: z.string().default(""),
  MAIL_FROM: z.string().default("Hassan from Kyne.dev <hello@kyne.dev>"),
  PLAYWRIGHT_HEADLESS: bool(true),
  /** Gmail accounts that send outreach and get read for replies: "a@gmail.com:app password,b@gmail.com:app password". */
  MAILBOXES: z.string().default(""),
  /** With MAILBOXES set: outreach emails per UTC day still sent over SMTP_HOST (0 = all go through Gmail). The Gmails get the rest of dailyEmailCap. */
  SMTP_DAILY_CAP: z.coerce.number().int().min(0).default(0),

  /** quotes/posts.kyne.dev DB (hosting/): pitch-link opens, plays and contact forms for the Campaign page. Empty = not shown. */
  KYNE_OFFERS_DATABASE_URL: z.string().default(""),

  AI_MOCK: bool(true),
  /** TheFreeLLM worker: POST {AI_ENDPOINT} { query, system, max_tokens, temperature }. Used instead of AI_BASE_URL when set. */
  AI_ENDPOINT: z.string().default(""),
  FREE_LLM_TOKEN: z.string().default(""),
  /** A second TheFreeLLM worker (own free quotas), tried when AI_ENDPOINT fails. */
  AI_FALLBACK_ENDPOINT: z.string().default(""),
  AI_FALLBACK_TOKEN: z.string().default(""),
  AI_BASE_URL: z.string().default(""),
  AI_API_KEY: z.string().default(""),
  AI_MODEL: z.string().default("default"),
  AI_TIMEOUT_MS: z.coerce.number().default(60000),
  AI_MAX_CONCURRENCY: z.coerce.number().default(2),
});

export type Env = z.infer<typeof schema>;

// Next.js loads .env itself; the worker and scripts import "@/lib/load-env" first.
export const env: Env = schema.parse(process.env);
