/**
 * Lead lifecycle. The pipeline moves a lead left to right:
 *
 *   discovered ─scrape─▶ qualified ─build─▶ building ─poll/webhook─▶ demo_ready ─outreach─▶ contacted
 *        │                                                                                    │
 *        └─▶ disqualified (no email and no form)                     replied / won / lost ◀───┘
 *
 * Any stage can end in `failed` (retries exhausted; see lead.failedStage).
 * `paused` and `suppressed` are set by a person or by the suppression list.
 */
export const LEAD_STATUSES = [
  "discovered",
  "qualified",
  "disqualified",
  "building",
  "demo_ready",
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

export const OUTREACH_STATUSES = ["sent", "failed", "skipped"] as const;
export type OutreachStatus = (typeof OUTREACH_STATUSES)[number];

/** Every scheduled job. Keys of JOBS in src/lib/pipeline/registry.ts. */
export const JOB_NAMES = ["discover", "scrape", "build", "build-poll", "outreach"] as const;
export type JobName = (typeof JOB_NAMES)[number];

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
