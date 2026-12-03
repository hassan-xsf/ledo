import type { JobStatus, LeadStatus, OutreachStatus, SocialStatus } from "@/lib/types";

export type Tone =
  | "neutral"
  | "sky"
  | "amber"
  | "teal"
  | "indigo"
  | "violet"
  | "green"
  | "red"
  | "rose"
  | "orange";

/** Static class strings so Tailwind can see every combination. */
export const TONE_CLASSES: Record<Tone, { pill: string; dot: string; text: string; bar: string }> = {
  neutral: { pill: "bg-tone-neutral/10 text-tone-neutral ring-tone-neutral/20", dot: "bg-tone-neutral", text: "text-tone-neutral", bar: "bg-tone-neutral" },
  sky: { pill: "bg-tone-sky/10 text-tone-sky ring-tone-sky/25", dot: "bg-tone-sky", text: "text-tone-sky", bar: "bg-tone-sky" },
  amber: { pill: "bg-tone-amber/10 text-tone-amber ring-tone-amber/25", dot: "bg-tone-amber", text: "text-tone-amber", bar: "bg-tone-amber" },
  teal: { pill: "bg-tone-teal/10 text-tone-teal ring-tone-teal/25", dot: "bg-tone-teal", text: "text-tone-teal", bar: "bg-tone-teal" },
  indigo: { pill: "bg-tone-indigo/10 text-tone-indigo ring-tone-indigo/25", dot: "bg-tone-indigo", text: "text-tone-indigo", bar: "bg-tone-indigo" },
  violet: { pill: "bg-tone-violet/10 text-tone-violet ring-tone-violet/25", dot: "bg-tone-violet", text: "text-tone-violet", bar: "bg-tone-violet" },
  green: { pill: "bg-tone-green/10 text-tone-green ring-tone-green/25", dot: "bg-tone-green", text: "text-tone-green", bar: "bg-tone-green" },
  red: { pill: "bg-tone-red/10 text-tone-red ring-tone-red/25", dot: "bg-tone-red", text: "text-tone-red", bar: "bg-tone-red" },
  rose: { pill: "bg-tone-rose/10 text-tone-rose ring-tone-rose/20", dot: "bg-tone-rose", text: "text-tone-rose", bar: "bg-tone-rose" },
  orange: { pill: "bg-tone-orange/10 text-tone-orange ring-tone-orange/25", dot: "bg-tone-orange", text: "text-tone-orange", bar: "bg-tone-orange" },
};

export const LEAD_STATUS_META: Record<LeadStatus, { label: string; tone: Tone; hint: string }> = {
  discovered: { label: "Discovered", tone: "neutral", hint: "Found by discovery, waiting to be scraped" },
  qualified: { label: "Qualified", tone: "sky", hint: "Has an email or contact form; websites mode: waiting for a demo build" },
  disqualified: { label: "Disqualified", tone: "neutral", hint: "No email and no usable contact form" },
  building: { label: "Building", tone: "amber", hint: "Websites mode: demo site requested from the builder" },
  demo_ready: { label: "Ready to send", tone: "teal", hint: "Waiting for outreach (products mode: the pitch; websites mode: the demo is live)" },
  handoff: { label: "Needs a person", tone: "amber", hint: "The bot can't send the contact form (captcha or failures); finish it in the extension's Forms tab" },
  contacted: { label: "Contacted", tone: "indigo", hint: "Pitch sent by form or email" },
  replied: { label: "Replied", tone: "violet", hint: "The business replied" },
  won: { label: "Won", tone: "green", hint: "Converted to a client" },
  lost: { label: "Lost", tone: "rose", hint: "Not interested" },
  failed: { label: "Failed", tone: "red", hint: "Retries exhausted at some stage" },
  paused: { label: "Paused", tone: "orange", hint: "Held back by hand; jobs skip it" },
  suppressed: { label: "Suppressed", tone: "neutral", hint: "On the suppression list; never contacted" },
};

export const JOB_STATUS_TONE: Record<JobStatus | "skipped", Tone> = {
  running: "sky",
  success: "green",
  partial: "amber",
  error: "red",
  skipped: "neutral",
};

export const OUTREACH_STATUS_TONE: Record<OutreachStatus, Tone> = {
  sent: "green",
  failed: "red",
  skipped: "neutral",
  queued: "amber",
};

export const SOCIAL_STATUS_TONE: Record<SocialStatus, Tone> = {
  found: "neutral",
  enriched: "sky",
  qualified: "indigo",
  rejected: "neutral",
  building: "amber",
  demo_ready: "teal",
  ready: "orange",
  contacted: "indigo",
  replied: "violet",
  won: "green",
  lost: "rose",
  skipped: "neutral",
  failed: "red",
};
