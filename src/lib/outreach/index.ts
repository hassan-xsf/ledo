import { and, count, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { outreachMessages, type Lead } from "@/db/schema";
import { env } from "@/lib/env";
import { claimLeads, isSuppressed, logEvent, recordFailure, transitionLead } from "@/lib/pipeline/leads";
import { getSettings, type Settings } from "@/lib/settings";
import type { ContactMethod, JobOptions, JobResult } from "@/lib/types";
import { addressOf, sendEmail } from "./email";
import { closeBrowser, submitContactForm, type FormValues } from "./form";
import { draftOutreach, type Draft } from "./ai-copy";
import { renderFormMessage, unsubscribeUrl, type RenderedMessage } from "./templates";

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

/** True if `now` falls in [start, end) local hours. Supports windows that wrap midnight. */
export function inSendWindow(now: Date, limits: Pick<Settings["limits"], "sendWindowStartHour" | "sendWindowEndHour">): boolean {
  const h = now.getHours();
  const { sendWindowStartHour: start, sendWindowEndHour: end } = limits;
  if (start === end) return true;
  return start < end ? h >= start && h < end : h >= start || h < end;
}

/**
 * Messages sent so far today (UTC). In live mode only real sends count; in
 * dry-run mode dry-run sends count too, so the cap behaves the same in testing.
 */
export async function sentToday(): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const [row] = await db
    .select({ n: count() })
    .from(outreachMessages)
    .where(
      and(
        eq(outreachMessages.status, "sent"),
        gte(outreachMessages.sentAt, startOfDay),
        env.OUTREACH_DRY_RUN ? undefined : eq(outreachMessages.dryRun, false),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Phase 3: contact leads whose demo is ready. Tries the contact form first
 * (when allowed), falls back to email in the same run, and logs every attempt
 * in outreach_messages. A manual run for one lead (opts.leadId) ignores the
 * send window and the daily cap.
 */
export async function runOutreachJob(opts: JobOptions = {}): Promise<JobResult> {
  const settings = await getSettings();
  const { limits } = settings;
  const manual = opts.leadId !== undefined;

  if (!manual && !inSendWindow(new Date(), limits)) {
    return empty(`Outside send window (${limits.sendWindowStartHour}:00-${limits.sendWindowEndHour}:00)`);
  }
  const remaining = manual ? 1 : limits.dailyOutreachCap - (await sentToday());
  if (remaining <= 0) return empty(`Daily cap of ${limits.dailyOutreachCap} reached`);

  const batch = await claimLeads("demo_ready", Math.min(opts.limit ?? limits.outreachBatch, remaining), opts.leadId);
  if (batch.length === 0) return empty("No leads ready for outreach");

  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  try {
    // One at a time: the browser is shared and sites shouldn't see bursts.
    for (const lead of batch) {
      result.processed++;
      try {
        const outcome = await contactLead(lead, settings);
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

async function contactLead(lead: Lead, settings: Settings): Promise<LeadOutcome> {
  if (await isSuppressed([...lead.emails, lead.primaryEmail, lead.domain])) {
    await transitionLead(lead, "suppressed", { stage: "outreach", message: "On the suppression list; not contacted" });
    return "skipped";
  }
  if (!lead.demoUrl) {
    await transitionLead(lead, "qualified", { stage: "outreach", message: "No demo URL; sent back to be rebuilt" });
    return "skipped";
  }

  const channels = chooseChannels(lead, settings);
  if (channels.length === 0) {
    const why = lead.contactForm?.hasCaptcha ? "Contact form has a captcha and no email is known" : "No usable contact form or email";
    await transitionLead(lead, "failed", { stage: "outreach", message: why });
    return "failed";
  }

  const copy = await draftOutreach(lead, settings);
  const errors: string[] = [];
  let allPermanent = true;
  for (const channel of channels) {
    const attempt = channel === "form" ? await tryForm(lead, settings, copy.form) : await tryEmail(lead, copy.email, settings);
    if (attempt.ok) {
      const via = channels.length > 1 && channel !== channels[0] ? ` (after ${channels[0]} failed)` : "";
      await transitionLead(lead, "contacted", {
        stage: "outreach",
        message: `Contacted by ${channel}${via}${env.OUTREACH_DRY_RUN ? " [dry run]" : ""}`,
        patch: { contactMethod: channel, contactedAt: new Date() },
        data: { channel, dryRun: env.OUTREACH_DRY_RUN, ...attempt.detail, previousErrors: errors.length ? errors : undefined },
      });
      return "contacted";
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

  const message = errors.join("; ");
  if (allPermanent) {
    await transitionLead(lead, "failed", { stage: "outreach", message, patch: { lastError: message } });
  } else {
    await recordFailure(lead, "outreach", message);
  }
  return "failed";
}

/** Channels to try, in order. Form is skipped when it has a captcha. */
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
