/**
 * Lead lifecycle. The pipeline moves a lead left to right:
 *
 *   discovered ─scrape─▶ qualified ─build─▶ building ─poll/webhook─▶ demo_ready ─outreach─▶ contacted
 *        │                                                                                    │
 *        └─▶ disqualified (no email and no form)                     replied / won / lost ◀───┘
 *
 * demo_ready ─▶ handoff when the bot can't send the form (captcha, or it kept failing); a person
 * finishes it in the extension, which moves it to contacted.
 * Any stage can end in `failed` (retries exhausted; see lead.failedStage).
 * `paused` and `suppressed` are set by a person or by the suppression list.
 */
export const LEAD_STATUSES = [
  "discovered",
  "qualified",
  "disqualified",
  "building",
  "demo_ready",
  "handoff",
  "contacted",
  "replied",
  "won",
  "lost",
  "failed",
  "paused",
  "suppressed",
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const PIPELINE_STAGES = ["discovery", "scrape", "build", "outreach", "manual"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const CONTACT_METHODS = ["form", "email"] as const;
export type ContactMethod = (typeof CONTACT_METHODS)[number];

/** "queued": an email held back (daily cap / auto-email off) after the form went out; sent by a later outreach run. */
export const OUTREACH_STATUSES = ["sent", "failed", "skipped", "queued"] as const;
export type OutreachStatus = (typeof OUTREACH_STATUSES)[number];

/** Every scheduled job. Keys of JOBS in src/lib/pipeline/registry.ts. */
export const JOB_NAMES = [
  "discover",
  "scrape",
  "build",
  "build-poll",
  "outreach",
  "social-discover",
  "social-enrich",
  "social-qualify",
  "social-build",
  "social-draft",
  "retry-failed",
  "inbox",
  "watch",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Theme families Kyne Studio can build (LEDO_THEMES in the-templates). Add one when the builder gets it. */
export const BUILDER_THEMES = ["landscaping", "clothing", "food", "home", "fitness", "beauty", "photography", "events"] as const;
export type BuilderTheme = (typeof BUILDER_THEMES)[number];

/** A niche Ledo targets (Settings → Niches). */
export interface Niche {
  name: string;
  theme: BuilderTheme;
  /** Used for website-lead campaigns. */
  website: boolean;
  /** Expected of social leads. */
  social: boolean;
}

export const JOB_STATUSES = ["running", "success", "partial", "error"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Brand details lifted from the lead's site; forwarded to the website builder. */
export interface Branding {
  title?: string;
  tagline?: string;
  description?: string;
  logoUrl?: string;
  faviconUrl?: string;
  /** Hex colours, most prominent first. */
  colors?: string[];
  fonts?: string[];
  services?: string[];
  images?: string[];
  socials?: Record<string, string>;
  /** Short plain-text excerpt of the homepage copy. */
  textSample?: string;
}

export type ContactFormFieldRole =
  | "name"
  | "first_name"
  | "last_name"
  | "email"
  | "phone"
  | "company"
  | "website"
  | "subject"
  | "message"
  | "consent"
  | "unknown";

export interface ContactFormField {
  /** CSS selector that uniquely targets the input on the page. */
  selector: string;
  name?: string;
  label?: string;
  type: string; // input type, "textarea" or "select"
  required: boolean;
  role: ContactFormFieldRole;
  options?: string[];
}

/** A contact form found while scraping. Phase 3 fills it in. */
export interface ContactForm {
  pageUrl: string;
  /** CSS selector for the <form>. */
  selector: string;
  action?: string;
  method?: string;
  fields: ContactFormField[];
  submitSelector?: string;
  hasCaptcha: boolean;
  captchaType?: string;
}

/** How badly a lead's current site needs a redesign (src/lib/scraper/site-audit.ts). */
export interface SiteAudit {
  /** 0-100, higher = needs us more. */
  score: number;
  /** Heaviest first; `text` is a factual phrase safe to quote to the owner. */
  issues: { code: string; text: string; weight: number }[];
  checkedAt: string;
}

/** What every job processor returns. */
export interface JobResult {
  processed: number;
  succeeded: number;
  failed: number;
  message?: string;
}

export interface JobOptions {
  /** Max items to process this run. */
  limit?: number;
  /** Process just this lead (manual retry from the dashboard). */
  leadId?: number;
  /** Discovery only: run just this campaign. */
  campaignId?: number;
}

// ── Social leads (Instagram / Facebook sellers with no real website) ─────────

/**
 *   found ─enrich─▶ enriched ─qualify─▶ qualified ─build─▶ building ─▶ demo_ready ─draft─▶ ready
 *     │                 │                                                                  │ intern
 *     └─▶ rejected ◀────┘ (rule or AI said no)              skipped ◀── Skip ── contacted ◀┘ Mark sent
 *                                                                          │
 *                                                       replied / won / lost ◀┘ Got reply
 */
export const SOCIAL_STATUSES = [
  "found",
  "enriched",
  "qualified",
  "rejected",
  "building",
  "demo_ready",
  "ready",
  "contacted",
  "replied",
  "won",
  "lost",
  "skipped",
  "failed",
] as const;
export type SocialStatus = (typeof SOCIAL_STATUSES)[number];

export const SOCIAL_PLATFORMS = ["instagram", "facebook"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/** Where a source finds seed accounts. */
export const SOCIAL_SOURCE_TYPES = ["search", "hashtag", "ad_library", "accounts"] as const;
export type SocialSourceType = (typeof SOCIAL_SOURCE_TYPES)[number];

export const SOCIAL_CHANNELS = ["whatsapp", "messenger", "instagram", "email"] as const;
export type SocialChannel = (typeof SOCIAL_CHANNELS)[number];

/** What the account's bio link points at. Only "website" counts as a real site. */
export type BioLinkType = "none" | "whatsapp" | "link_in_bio" | "form" | "marketplace" | "social" | "website";

export const SKIP_REASONS = ["not_a_seller", "has_website", "private", "wrong_niche", "cant_message", "other"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export const REPLY_CATEGORIES = ["interested", "question", "not_interested", "has_website", "other"] as const;
export type ReplyCategory = (typeof REPLY_CATEGORIES)[number];

export interface SocialPost {
  url?: string;
  caption?: string;
  imageUrl?: string;
  timestamp?: string;
  commentsCount?: number;
  likesCount?: number;
  /** Comment text we could see (provider-dependent; may be empty). */
  comments: string[];
  /** Accounts tagged, mentioned or co-authoring the post (lookalike seeds). */
  tagged: string[];
}

/** Profile as returned by any provider, normalised. */
export interface SocialProfile {
  platform: SocialPlatform;
  handle: string;
  displayName?: string;
  bio?: string;
  category?: string;
  followers?: number;
  following?: number;
  postsCount?: number;
  isBusiness?: boolean;
  isPrivate?: boolean;
  profilePicUrl?: string;
  externalUrls: string[];
  businessEmail?: string;
  businessPhone?: string;
  /** Linked Facebook Page (Instagram) or Instagram account (Facebook). */
  linkedPage?: string;
  /** Facebook only: the Page is running ads right now. */
  runningAds?: boolean;
  posts: SocialPost[];
  related: string[];
  /** Only counts were available (no bio, links or posts). */
  partial?: boolean;
}

/** The AI's read of an account. */
export interface SocialAiVerdict {
  isSeller: boolean;
  niche: string;
  market: string;
  /** ISO 3166 alpha-2; missing on verdicts from before 2026-11-28. */
  country?: string;
  language: string;
  products: { name: string; price?: string }[];
  nicheMatch: boolean;
  confidence: number;
  reason: string;
}

export interface PainSignals {
  price: number;
  order: number;
  available: number;
  /** A few matching comments, for the intern. */
  examples: string[];
  /** Comments we could read; 0 means the score is unknown. */
  checked: number;
}
