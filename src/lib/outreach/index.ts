import { and, countDistinct, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { outreachMessages, type Lead } from "@/db/schema";
import { env } from "@/lib/env";
import { claimLeads, isSuppressed, logEvent, recordFailure, releaseLead, transitionLead } from "@/lib/pipeline/leads";
import { getSettings, type Settings } from "@/lib/settings";
import type { ContactMethod, JobOptions, JobResult } from "@/lib/types";
import { addressOf, sendEmail } from "./email";
import { closeBrowser, submitContactForm, type FormValues } from "./form";
import { draftOutreach, type Draft } from "./ai-copy";
import { renderFormMessage, unsubscribeUrl, type RenderedMessage } from "./templates";
import { leadTimeZone, localHour } from "./timezone";

export { sendTestEmail } from "./email";
export { checkDraft, draftOutreach, type Draft, type OutreachCopy } from "./ai-copy";
export { closeBrowser, submitContactForm, type FormValues, type SubmitResult } from "./form";
export {
  parseUnsubscribeToken,
  renderEmail,
  renderFormMessage,
  templateVars,
  unsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from "./templates";

/** Form failures that retrying won't fix. */
const PERMANENT_FORM_FAILURES = new Set(["captcha"]);

const empty = (message: string): JobResult => ({ processed: 0, succeeded: 0, failed: 0, message });

/** True if `now` falls in [start, end) local hours (in `timeZone`, else the worker's). Supports windows that wrap midnight. */
export function inSendWindow(now: Date, limits: Pick<Settings["limits"], "sendWindowStartHour" | "sendWindowEndHour">, timeZone?: string | null): boolean {
  const h = localHour(now, timeZone);
  const { sendWindowStartHour: start, sendWindowEndHour: end } = limits;
  if (start === end) return true;
  return start < end ? h >= start && h < end : h >= start || h < end;
}

/**
 * Sends allowed by now so the daily cap spreads across the send window
 * (40 over 9-17 = one every ~12 min) instead of going out in a burst.
 * One slot ahead so the first run of the day can send.
 */
export function pacedCap(now: Date, limits: Pick<Settings["limits"], "sendWindowStartHour" | "sendWindowEndHour" | "dailyOutreachCap">): number {
  const { sendWindowStartHour: start, sendWindowEndHour: end, dailyOutreachCap: cap } = limits;
  const windowMin = (((end - start + 24) % 24) || 24) * 60;
  const into = (((now.getHours() - start + 24) % 24) * 60 + now.getMinutes()) % (24 * 60);
  return Math.min(cap, Math.ceil((cap * (into + 1)) / windowMin) + 1);
}

/**
 * Businesses contacted so far today (UTC); form + email to one lead counts once. In live mode only real sends count; in
 * dry-run mode dry-run sends count too, so the cap behaves the same in testing.
 */
export async function sentToday(channel?: ContactMethod): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const [row] = await db
    .select({ n: countDistinct(outreachMessages.leadId) })
    .from(outreachMessages)
    .where(
      and(
        eq(outreachMessages.status, "sent"),
        gte(outreachMessages.sentAt, startOfDay),
        channel ? eq(outreachMessages.channel, channel) : undefined,
        env.OUTREACH_DRY_RUN ? undefined : eq(outreachMessages.dryRun, false),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Phase 3: contact leads whose demo is ready. Sends on every usable channel
 * (contact form and email), and logs every attempt
 * in outreach_messages. A manual run for one lead (opts.leadId) ignores the
 * send window and the daily cap.
 */
export async function runOutreachJob(opts: JobOptions = {}): Promise<JobResult> {
  const settings = await getSettings();
  const { limits } = settings;
  const manual = opts.leadId !== undefined;

  if (!manual && !limits.autoForm && !limits.autoEmail) return empty("Auto-send is off (Settings → Limits)");
  // The send window is checked per lead, in the lead's own timezone (see contactLead).
  const sent = manual ? 0 : await sentToday();
  if (!manual && sent >= limits.dailyOutreachCap) return empty(`Daily cap of ${limits.dailyOutreachCap} reached`);
  const remaining = manual ? 1 : pacedCap(new Date(), limits) - sent;
  if (remaining <= 0) return empty(`Pacing: ${sent} sent, next slot later today`);

  const batch = await claimLeads("demo_ready", Math.min(opts.limit ?? limits.outreachBatch, remaining), opts.leadId);
  if (batch.length === 0) return empty("No leads ready for outreach");

  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  try {
    // One at a time: the browser is shared and sites shouldn't see bursts.
    let attempted = false;
    for (const lead of batch) {
      // Random 1-4 min gap between sends so they don't land at machine-regular times.
      if (attempted && !manual && !env.OUTREACH_DRY_RUN) await new Promise((r) => setTimeout(r, 60_000 + Math.random() * 180_000));
      result.processed++;
      try {
        const outcome = await contactLead(lead, settings, manual);
        attempted = outcome !== "skipped";
        if (outcome === "contacted") result.succeeded++;
        else if (outcome === "failed") result.failed++;
      } catch (err) {
        result.failed++;
        await recordFailure(lead, "outreach", err);
      }
    }
  } finally {
    await closeBrowser();
  }
  return { ...result, message: env.OUTREACH_DRY_RUN ? "Dry run: nothing was actually sent" : undefined };
}

type LeadOutcome = "contacted" | "failed" | "skipped";

interface Attempt {
  ok: boolean;
  error?: string;
  /** Retrying won't help (e.g. captcha). */
  permanent?: boolean;
  /** Form confirmation text, screenshot, message id… for the timeline. */
  detail?: Record<string, unknown>;
}

async function contactLead(lead: Lead, settings: Settings, manual: boolean): Promise<LeadOutcome> {
  if (await isSuppressed([...lead.emails, lead.primaryEmail, lead.domain])) {
    await transitionLead(lead, "suppressed", { stage: "outreach", message: "On the suppression list; not contacted" });
    return "skipped";
  }
  if (!lead.demoUrl) {
    await transitionLead(lead, "qualified", { stage: "outreach", message: "No demo URL; sent back to be rebuilt" });
    return "skipped";
  }

  // Business hours where the lead is, not where the worker is. Unknown location = the worker's clock.
  if (!manual && !inSendWindow(new Date(), settings.limits, leadTimeZone(lead.address))) {
    await releaseLead(lead.id, 60);
    return "skipped";
  }

  const channels = chooseChannels(lead, settings);
  if (channels.length === 0) {
    const why = lead.contactForm?.hasCaptcha ? "Contact form has a captcha and no email is known" : "No usable contact form or email";
    await transitionLead(lead, "failed", { stage: "outreach", message: why });
    return "failed";
  }
  // A scheduled run only uses the channels switched on; the rest wait for a person.
  // Emails have their own daily cap (deliverability); forms only count toward dailyOutreachCap.
  const emailRoom = manual || !channels.includes("email") || (await sentToday("email")) < settings.limits.dailyEmailCap;
  const allowed = manual ? channels : channels.filter((c) => (c === "form" ? settings.limits.autoForm : settings.limits.autoEmail && emailRoom));
  if (allowed.length === 0) {
    // ponytail: parked a day so it doesn't block the batch; a person can still send it any time.
    await releaseLead(lead.id, 24 * 60);
    return "skipped";
  }

  const copy = await draftOutreach(lead, settings);
  const errors: string[] = [];
  const sent: { channel: ContactMethod; detail?: Record<string, unknown> }[] = [];
  let allPermanent = true;
  // Every usable channel: a lead with a form and an email gets both.
  for (const channel of allowed) {
    const attempt = channel === "form" ? await tryForm(lead, settings, copy.form) : await tryEmail(lead, copy.email, settings);
    if (attempt.ok) {
      sent.push({ channel, detail: attempt.detail });
      continue;
    }
    errors.push(`${channel}: ${attempt.error}`);
    allPermanent &&= attempt.permanent === true;
    await logEvent(
      lead.id,
      "outreach",
      `${channel}_failed`,
      `${channel === "form" ? "Form" : "Email"} attempt failed: ${attempt.error}`,
      attempt.detail,
    );
  }
  if (sent.length) {
    await transitionLead(lead, "contacted", {
      stage: "outreach",
      message: `Contacted by ${sent.map((s) => s.channel).join(" + ")}${errors.length ? ` (${errors.join("; ")})` : ""}${env.OUTREACH_DRY_RUN ? " [dry run]" : ""}`,
      patch: { contactMethod: sent[0].channel, contactedAt: new Date() },
      data: { channels: sent.map((s) => s.channel), dryRun: env.OUTREACH_DRY_RUN, ...Object.assign({}, ...sent.map((s) => s.detail)), errors: errors.length ? errors : undefined },
    });
    return "contacted";
  }

  const message = errors.join("; ");
  if (allPermanent) {
    await transitionLead(lead, "failed", { stage: "outreach", message, patch: { lastError: message } });
  } else {
    await recordFailure(lead, "outreach", message);
  }
  return "failed";
}

/** Channels to send on, in order (all of them are used). Form is skipped when it has a captcha. */
export function chooseChannels(
  lead: Pick<Lead, "contactForm" | "primaryEmail" | "emails">,
  settings: Pick<Settings, "limits">,
): ContactMethod[] {
  const form = lead.contactForm;
  const formUsable = !!form && !form.hasCaptcha && form.fields.length > 0;
  const emailUsable = !!recipientEmail(lead);
  if (formUsable && emailUsable) return settings.limits.preferForm ? ["form", "email"] : ["email", "form"];
  if (formUsable) return ["form"];
  if (emailUsable) return ["email"];
  return [];
}

function recipientEmail(lead: Pick<Lead, "primaryEmail" | "emails">): string | null {
  return lead.primaryEmail ?? lead.emails[0] ?? null;
}

/** What we type into contact forms, from the sender profile. */
export function formValuesFor(lead: Lead, settings: Settings, message: RenderedMessage = renderFormMessage(lead, settings)): FormValues {
  const { sender } = settings;
  const [first, ...rest] = sender.name.trim().split(/\s+/);
  return {
    name: sender.name,
    firstName: first ?? sender.name,
    lastName: rest.join(" ") || sender.company.replace(/\.[a-z]+$/i, ""),
    email: sender.email,
    phone: sender.phone || sender.whatsapp,
    company: sender.company,
    website: sender.website,
    subject: message.subject,
    message: message.body,
  };
}

async function tryForm(lead: Lead, settings: Settings, draft: Draft): Promise<Attempt> {
  const form = lead.contactForm!;
  const values = formValuesFor(lead, settings, draft);
  let res: Awaited<ReturnType<typeof submitContactForm>>;
  try {
    res = await submitContactForm(form, values, { leadId: lead.id, dryRun: env.OUTREACH_DRY_RUN });
  } catch (err) {
    res = { ok: false, reason: `error: ${err instanceof Error ? err.message : String(err)}` };
  }
  const error = res.ok ? null : [res.reason ?? "unknown", res.confirmationText].filter(Boolean).join(": ");
  await db.insert(outreachMessages).values({
    leadId: lead.id,
    channel: "form",
    status: res.ok ? "sent" : "failed",
    recipient: form.pageUrl,
    subject: values.subject,
    body: values.message,
    dryRun: env.OUTREACH_DRY_RUN,
    generatedBy: draft.generatedBy,
    screenshotPath: res.screenshotPath ?? null,
    error,
    sentAt: res.ok ? new Date() : null,
  });
  const detail = { pageUrl: form.pageUrl, confirmation: res.confirmationText, screenshotPath: res.screenshotPath, ...copyDetail(draft) };
  return res.ok
    ? { ok: true, detail }
    : { ok: false, error: error ?? "unknown", permanent: PERMANENT_FORM_FAILURES.has(res.reason ?? ""), detail };
}

async function tryEmail(lead: Lead, draft: Draft, settings: Settings): Promise<Attempt> {
  const to = recipientEmail(lead)!;
  const { subject, body } = draft;
  let messageId: string | null = null;
  let error: string | null = null;
  try {
    messageId = await sendEmail({
      to,
      subject,
      text: body,
      unsubscribeUrl: unsubscribeUrl(lead.id),
      replyTo: settings.sender.email || addressOf(env.MAIL_FROM),
    });
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  await db.insert(outreachMessages).values({
    leadId: lead.id,
    channel: "email",
    status: error ? "failed" : "sent",
    recipient: to,
    subject,
    body,
    dryRun: env.OUTREACH_DRY_RUN,
    generatedBy: draft.generatedBy,
    providerMessageId: messageId,
    error,
    sentAt: error ? null : new Date(),
  });
  const detail = { to, ...copyDetail(draft) };
  return error ? { ok: false, error, detail } : { ok: true, detail: { ...detail, messageId } };
}

/** Timeline data saying who wrote the copy, and why the AI draft was dropped if it was. */
function copyDetail(draft: Draft): Record<string, unknown> {
  return { generatedBy: draft.generatedBy, aiFallbackReason: draft.fallbackReason };
}
