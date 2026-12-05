import { resolveMx } from "node:dns/promises";
import { and, asc, countDistinct, eq, gte, isNull, like, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { leads, outreachMessages, type Lead } from "@/db/schema";
import { env } from "@/lib/env";
import { claimLeads, isSuppressed, logEvent, MAX_ATTEMPTS, recordFailure, releaseLead, transitionLead } from "@/lib/pipeline/leads";
import { OFFER_URL } from "@/lib/offer";
import { getSettings, type Settings } from "@/lib/settings";
import type { ContactMethod, JobOptions, JobResult, LeadStatus } from "@/lib/types";
import { addressOf, mailboxes, sendEmail } from "./email";
import { pickEmailSlot, type EmailRoute, type EmailSlot, type RouteState } from "./email-slot";
import { closeBrowser, submitContactForm, type FormValues } from "./form";
import { draftOutreach, type Draft } from "./ai-copy";
import { renderFollowUp, renderFormMessage, unsubscribeUrl, type RenderedMessage } from "./templates";
import { inSendWindow, leadTimeZone, pickOpen } from "./timezone";

export { sendTestEmail } from "./email";
export { checkDraft, draftOutreach, type Draft, type OutreachCopy } from "./ai-copy";
export { closeBrowser, submitContactForm, type FormValues, type SubmitResult } from "./form";
export {
  parseUnsubscribeToken,
  renderEmail,
  renderFollowUp,
  renderFormMessage,
  templateVars,
  unsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from "./templates";

/** Leads contacted at once per run. Chromium is the heavy part; the VM has 1 vCPU. */
const FORM_CONCURRENCY = 2;

/**
 * Form failures the bot can't fix by retrying: captcha, or the form itself is wrong (nothing to fill, rejects our
 * values, server refuses it). These go straight to a person in the extension.
 * Timeouts, 5xx, "no confirmation" and "form not found" (usually a page too slow to render on the busy VM) are
 * retried first (MAX_ATTEMPTS), then handed over too.
 */
export function isPermanentFormFailure(reason: string | undefined): boolean {
  return /^(captcha|no_fields_filled|validation|http_4\d\d)$/.test(reason ?? "");
}

const empty = (message: string): JobResult => ({ processed: 0, succeeded: 0, failed: 0, message });

let stopping = false;
/** Worker shutdown: finish the lead in hand, release the rest, so the run ends before the process exits. */
export function stopOutreach() {
  stopping = true;
}

/** setTimeout that ends early once stopOutreach() is called. */
async function pause(ms: number) {
  for (const end = Date.now() + ms; !stopping && Date.now() < end; ) await new Promise((r) => setTimeout(r, Math.min(1000, end - Date.now())));
}

export { inSendWindow, pickOpen };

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

/** Last slot handed out per sender in this process, so parallel leads can't both take the same free slot. */
const lastPicked = new Map<EmailRoute, number>();

/**
 * Which sender takes the next email. SMTP gets SMTP_DAILY_CAP of dailyEmailCap and the Gmails the rest; each keeps a
 * gap of EMAIL_SPREAD_MINUTES / its cap between emails (pickEmailSlot). `noGap`: a person's manual send only respects
 * the caps. SMTP sends are told apart by their Message-ID (nodemailer ends it with the From domain, e.g. "@kyne.dev>").
 * Taking a slot reserves it.
 */
async function emailSlot(settings: Settings, noGap = false): Promise<EmailSlot> {
  const total = settings.limits.dailyEmailCap;
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const isSmtp = sql<boolean>`coalesce(${outreachMessages.providerMessageId} like ${`%@${addressOf(env.MAIL_FROM).split("@")[1]}>`}, false)`;
  const rows = await db
    .select({ smtp: isSmtp, n: countDistinct(outreachMessages.leadId), last: sql<string | null>`max(${outreachMessages.sentAt})` })
    .from(outreachMessages)
    .where(
      and(
        eq(outreachMessages.status, "sent"),
        eq(outreachMessages.channel, "email"),
        gte(outreachMessages.sentAt, startOfDay),
        env.OUTREACH_DRY_RUN ? undefined : eq(outreachMessages.dryRun, false),
      ),
    )
    // By position: the same expression twice gets two bind params, which Postgres won't match.
    .groupBy(sql`1`);
  const stat = (smtp?: boolean) => {
    const r = rows.filter((x) => smtp === undefined || x.smtp === smtp);
    return { sent: r.reduce((s, x) => s + Number(x.n), 0), last: Math.max(0, ...r.map((x) => (x.last ? new Date(x.last).getTime() : 0))) };
  };
  const split = env.SMTP_DAILY_CAP > 0 && env.SMTP_HOST.trim() !== "" && mailboxes().length > 0;
  const smtpCap = Math.min(env.SMTP_DAILY_CAP, total);
  const routes: RouteState[] = split
    ? [{ via: "smtp", cap: smtpCap, ...stat(true) }, { via: "mailbox", cap: total - smtpCap, ...stat(false) }]
    : [{ via: mailboxes().length ? "mailbox" : "smtp", cap: total, ...stat() }];
  for (const r of routes) r.last = Math.max(r.last, lastPicked.get(r.via) ?? 0);

  const now = Date.now();
  const slot = pickEmailSlot(routes, now, noGap);
  if (slot.via) lastPicked.set(slot.via, now);
  return slot;
}

/**
 * Phase 3: contact leads whose demo is ready. Sends on every usable channel
 * (contact form and email), and logs every attempt
 * in outreach_messages. A manual run for one lead (opts.leadId) ignores the
 * send window and the daily cap, but not the daily email cap.
 */
export async function runOutreachJob(opts: JobOptions = {}): Promise<JobResult> {
  const settings = await getSettings();
  const { limits } = settings;
  const manual = opts.leadId !== undefined;

  if (!manual && !limits.autoForm && !(limits.useEmail && limits.autoEmail)) return empty("Auto-send is off (Settings → Limits)");
  // The send window is checked per lead, in the lead's own timezone (see contactLead).
  const sent = manual ? 0 : await sentToday();
  if (!manual && sent >= limits.dailyOutreachCap) return empty(`Daily cap of ${limits.dailyOutreachCap} reached`);
  const remaining = manual ? 1 : pacedCap(new Date(), limits) - sent;
  if (remaining <= 0) return empty(`Pacing: ${sent} sent, next slot later today`);

  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  // One queued (held-back) email per scheduled run, before new leads: it has waited longest.
  const queued = manual ? null : await sendQueuedEmail(settings);
  if (queued) {
    result.processed++;
    result[queued === "sent" ? "succeeded" : "failed"]++;
  }
  const room = Math.min(opts.limit ?? limits.outreachBatch, remaining - (queued ? 1 : 0));
  // Leads sit in city blocks, so a plain batch of `room` is often all one closed timezone. Claim a wider pool and
  // send only leads inside their send window; closed ones wait an hour, spare open ones go straight back.
  const pool = room > 0 ? await claimLeads("demo_ready", manual || opts.leadId ? room : Math.min(room * 10, 200), opts.leadId) : [];
  // Captcha / email-only leads never open a browser (handoff or park), so settle all of them now instead of letting them
  // fill the batch: on 12-04 ~90% had captchas, so 15-lead runs sent nothing while sendable forms waited behind them.
  const quick = manual || opts.leadId ? [] : pool.filter((l) => chooseChannels(l, settings).length === 0);
  for (const lead of quick) {
    result.processed++;
    try {
      if ((await contactLead(lead, settings, false)) === "failed") result.failed++;
    } catch (err) {
      result.failed++;
      await recordFailure(lead, "outreach", err);
    }
  }
  const sendable = pool.filter((l) => !quick.includes(l));
  const { batch, closed, spare } = manual || opts.leadId ? { batch: pool, closed: [], spare: [] } : pickOpen(sendable, new Date(), limits, room);
  await Promise.all([...closed.map((l) => releaseLead(l.id, 60)), ...spare.map((l) => releaseLead(l.id))]);
  if (batch.length === 0) return result.processed ? result : empty("No leads ready for outreach");

  try {
    // A few at once: each form is a different site in its own browser context. Emails keep a gap (deliverEmail).
    // ponytail: parallel leads read the email cap before any of them sends, so it can overshoot by FORM_CONCURRENCY - 1.
    const queue = [...batch];
    const next = async (): Promise<void> => {
      for (let lead = queue.shift(); lead; lead = queue.shift()) {
        if (stopping) {
          await releaseLead(lead.id);
          continue;
        }
        result.processed++;
        try {
          const outcome = await contactLead(lead, settings, manual);
          if (outcome === "contacted") result.succeeded++;
          else if (outcome === "failed") result.failed++;
          else if (outcome === "capped") result.message = `Not sent: daily email cap of ${limits.dailyEmailCap} reached and there's no contact form. Try again tomorrow.`;
        } catch (err) {
          result.failed++;
          await recordFailure(lead, "outreach", err);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FORM_CONCURRENCY, batch.length) }, next));
  } finally {
    await closeBrowser();
  }
  return { ...result, message: env.OUTREACH_DRY_RUN ? "Dry run: nothing was actually sent" : result.message };
}

/** "capped": a manual send that only had email, with the email cap already reached. */
type LeadOutcome = "contacted" | "failed" | "skipped" | "handoff" | "capped";

interface Attempt {
  ok: boolean;
  error?: string;
  /** Retrying won't help (e.g. captcha). */
  permanent?: boolean;
  /** The form turned out to be a mailto link and was dropped from the lead. */
  formGone?: boolean;
  /** Form confirmation text, screenshot, message id… for the timeline. */
  detail?: Record<string, unknown>;
}

async function contactLead(lead: Lead, settings: Settings, manual: boolean): Promise<LeadOutcome> {
  if (await isSuppressed([...lead.emails, lead.primaryEmail, lead.domain])) {
    await transitionLead(lead, "suppressed", { stage: "outreach", message: "On the suppression list; not contacted" });
    return "skipped";
  }
  // Websites mode: a lead readied in products mode has no demo of its own, so it goes back to be built.
  if (!lead.demoUrl || (settings.offer.mode === "websites" && lead.demoUrl === OFFER_URL)) {
    await transitionLead(lead, "qualified", { stage: "outreach", message: "No demo URL; sent back to be rebuilt" });
    return "skipped";
  }

  // Business hours where the lead is, not where the worker is. Unknown location = the worker's clock.
  if (!manual && !inSendWindow(new Date(), settings.limits, leadTimeZone(lead.address))) {
    await releaseLead(lead.id, 60);
    return "skipped";
  }

  const channels = chooseChannels(lead, settings);
  if (channels.length === 0 && !lead.contactForm && recipientEmail(lead)) {
    // Built back when email was on; parked, not failed, so turning email on again can pick it up (status back to demo_ready).
    await transitionLead(lead, "paused", { stage: "outreach", message: "Email only and email is off (Settings → Limits); not contacted" });
    return "skipped";
  }
  if (channels.length === 0) {
    // A form the bot can't send (captcha) still works for a person in the extension.
    if (lead.contactForm) return handOff(lead, lead.contactForm.hasCaptcha ? "Contact form has a captcha" : "Contact form has no fields the bot can fill");
    await transitionLead(lead, "failed", { stage: "outreach", message: "No usable contact form or email" });
    return "failed";
  }
  // A scheduled run only uses the channels switched on; the rest wait for a person.
  // Emails have their own daily cap (deliverability), hard even for manual sends; forms only count toward dailyOutreachCap.
  // Emails also keep a gap per sender (emailSlot); a person's manual send only respects the cap.
  const slot = channels.includes("email") && (manual || settings.limits.autoEmail) ? await emailSlot(settings, manual) : null;
  const emailRoom = !slot || slot.via !== null;
  const heldWhy = () =>
    emailRoom ? "auto-send email is off"
    : slot && slot.via === null && !slot.capped ? `next email slot in ${slot.waitMin} min`
    : `daily email cap of ${settings.limits.dailyEmailCap} reached`;
  const allowed = channels.filter((c) => (c === "form" ? manual || settings.limits.autoForm : (manual || settings.limits.autoEmail) && emailRoom));
  if (allowed.length === 0) {
    if (manual) {
      await releaseLead(lead.id);
      await logEvent(lead.id, "outreach", "email_held", `Send refused: daily email cap of ${settings.limits.dailyEmailCap} reached. Still ready; goes out on a later run.`);
      return "capped";
    }
    // Only the email gap is in the way: try this lead again once a sender is free.
    if (slot && slot.via === null && !slot.capped) {
      await releaseLead(lead.id, slot.waitMin);
      return "skipped";
    }
    // Email held and the form needs a person (captcha): hand the form over now, the email waits in the queue.
    if (lead.contactForm && !channels.includes("form")) {
      const why = heldWhy();
      const copy = await draftOutreach(lead, settings);
      const outcome = await handOff(lead, `Contact form has a captcha; email held (${why})`);
      await queueEmail(lead, copy.email, why);
      return outcome;
    }
    // ponytail: parked a day so it doesn't block the batch; a person can still send it any time.
    await releaseLead(lead.id, 24 * 60);
    return "skipped";
  }

  const copy = await draftOutreach(lead, settings);
  // A usable email that this run holds back (cap full / auto-email off). If the lead leaves demo_ready below, it's
  // queued for a later run (sendQueuedEmail) so it isn't lost; if the lead comes back for a retry, it's tried then.
  const held = channels.includes("email") && !allowed.includes("email") ? heldWhy() : null;
  const queueHeld = async () => {
    if (held) await queueEmail(lead, copy.email, held);
  };
  const errors: string[] = [];
  const sent: { channel: ContactMethod; detail?: Record<string, unknown> }[] = [];
  let allPermanent = true;
  let formLeft = !!lead.contactForm;
  // Every usable channel: a lead with a form and an email gets both.
  for (const channel of allowed) {
    const attempt = channel === "form" ? await tryForm(lead, settings, copy.form) : await tryEmail(lead, copy.email, settings, slot?.via ?? undefined);
    if (attempt.ok) {
      sent.push({ channel, detail: attempt.detail });
      continue;
    }
    errors.push(`${channel}: ${attempt.error}`);
    allPermanent &&= attempt.permanent === true;
    if (attempt.formGone) formLeft = false;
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
      message: `Contacted by ${sent.map((s) => s.channel).join(" + ")}${errors.length ? ` (${errors.join("; ")})` : ""}${held ? ` (email queued: ${held})` : ""}${env.OUTREACH_DRY_RUN ? " [dry run]" : ""}`,
      patch: { contactMethod: sent[0].channel, contactedAt: new Date() },
      data: { channels: sent.map((s) => s.channel), dryRun: env.OUTREACH_DRY_RUN, ...Object.assign({}, ...sent.map((s) => s.detail)), errors: errors.length ? errors : undefined },
    });
    await queueHeld();
    return "contacted";
  }

  const message = errors.join("; ");
  // Instead of ending as failed, a lead that still has a form goes to a person.
  if (formLeft && (allPermanent || lead.attempts + 1 >= MAX_ATTEMPTS)) {
    const outcome = await handOff(lead, message);
    await queueHeld();
    return outcome;
  }
  if (allPermanent) {
    await transitionLead(lead, "failed", { stage: "outreach", message, patch: { lastError: message } });
    await queueHeld();
  } else if (await recordFailure(lead, "outreach", message)) {
    await queueHeld();
  }
  return "failed";
}

/** Park the lead for a person to finish the form in the extension (Forms tab). */
async function handOff(lead: Lead, why: string): Promise<LeadOutcome> {
  await transitionLead(lead, "handoff", { stage: "outreach", message: `Handed to a person: ${why}`, patch: { lastError: why, claimedBy: null, claimedAt: null } });
  return "handoff";
}

/** Channels to send on, in order (all of them are used). Form is skipped when it has a captcha. */
export function chooseChannels(
  lead: Pick<Lead, "contactForm" | "primaryEmail" | "emails">,
  settings: Pick<Settings, "limits">,
): ContactMethod[] {
  const form = lead.contactForm;
  const formUsable = !!form && !form.hasCaptcha && form.fields.length > 0;
  const emailUsable = settings.limits.useEmail && !!recipientEmail(lead);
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
    zip: lead.address?.match(/\b\d{5}\b(?!.*\b\d{5}\b)/)?.[0],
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
  // Keep a form found again on the rendered page, and remember a captcha so later runs skip the bot.
  const fixed = res.repairedForm ?? form;
  if (res.repairedForm || (res.reason === "captcha" && !fixed.hasCaptcha)) {
    const saved = { ...fixed, hasCaptcha: fixed.hasCaptcha || res.reason === "captcha" };
    await db.update(leads).set({ contactForm: saved }).where(eq(leads.id, lead.id));
    lead.contactForm = saved;
  }
  if (res.reason === "mailto_form") {
    // The form only opens an email draft: drop it and email that address instead on the retry.
    const to = res.confirmationText?.trim().toLowerCase();
    const email = to && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(to) && !recipientEmail(lead) ? { emails: [to], primaryEmail: to } : {};
    await db.update(leads).set({ contactForm: null, ...email }).where(eq(leads.id, lead.id));
    return { ok: false, error: error ?? "mailto_form", permanent: !email.primaryEmail && !recipientEmail(lead), formGone: true, detail };
  }
  if (res.reason === "no_backend") {
    // Nothing behind the form: a person pressing Send wouldn't reach anyone either, so it never goes to handoff.
    await db.update(leads).set({ contactForm: null }).where(eq(leads.id, lead.id));
    return { ok: false, error: error ?? "no_backend", permanent: true, formGone: true, detail };
  }
  return res.ok
    ? { ok: true, detail }
    : { ok: false, error: error ?? "unknown", permanent: isPermanentFormFailure(res.reason), detail };
}

const NO_MX = "no_mx: the domain has no mail server";

/** False only when DNS says the domain has no MX record (or doesn't exist); a DNS hiccup counts as yes. */
export async function acceptsMail(email: string): Promise<boolean> {
  try {
    return (await resolveMx(email.split("@")[1] ?? "")).length > 0;
  } catch (err) {
    return !["ENODATA", "ENOTFOUND"].includes((err as NodeJS.ErrnoException).code ?? "");
  }
}

/** Next time this process may send an email: sends are spaced 20-40 s apart so they don't go out in a burst. */
let nextEmailAt = 0;

/** Send one outreach email; never throws. */
async function deliverEmail(leadId: number, to: string, subject: string, body: string, settings: Settings, via?: EmailRoute, headers?: Record<string, string>) {
  // A domain with no mail server: Gmail retries for 2 days ("Delivery incomplete") and then bounces. Drop the address now.
  if (!(await acceptsMail(to))) {
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    if (lead) {
      const emails = lead.emails.filter((e) => e.toLowerCase() !== to.toLowerCase());
      await db.update(leads).set({ emails, primaryEmail: lead.primaryEmail?.toLowerCase() === to.toLowerCase() ? (emails[0] ?? null) : lead.primaryEmail }).where(eq(leads.id, leadId));
    }
    return { messageId: null, error: NO_MX };
  }
  if (!env.OUTREACH_DRY_RUN) {
    const wait = nextEmailAt - Date.now();
    nextEmailAt = Math.max(Date.now(), nextEmailAt) + 20_000 + Math.random() * 20_000;
    if (wait > 0) await pause(wait);
  }
  try {
    const messageId = await sendEmail(
      {
        to,
        subject,
        text: body,
        unsubscribeUrl: unsubscribeUrl(leadId),
        replyTo: settings.sender.email || addressOf(env.MAIL_FROM),
        headers,
      },
      { via },
    );
    return { messageId, error: null };
  } catch (err) {
    return { messageId: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Save an email this run held back, ready to send on a later run. */
async function queueEmail(lead: Lead, draft: Draft, why: string) {
  const to = recipientEmail(lead)!;
  await db.insert(outreachMessages).values({
    leadId: lead.id,
    channel: "email",
    status: "queued",
    recipient: to,
    subject: draft.subject,
    body: draft.body,
    dryRun: env.OUTREACH_DRY_RUN,
    generatedBy: draft.generatedBy,
    error: `Held: ${why}`,
  });
  await logEvent(lead.id, "outreach", "email_queued", `Email to ${to} queued (${why}); it goes out on a later run`);
}

/** Lead statuses where a queued email is no longer wanted. */
const DROP_QUEUED = new Set<LeadStatus>(["replied", "won", "lost", "suppressed", "paused"]);

/**
 * Send the oldest queued email that's in its lead's send window, if auto-email is on and the email cap has room.
 * Queued emails for leads that replied, closed or unsubscribed meanwhile are dropped (status "skipped").
 */
async function sendQueuedEmail(settings: Settings): Promise<"sent" | "failed" | null> {
  const { limits } = settings;
  if (!limits.useEmail || !limits.autoEmail || (await sentToday("email")) >= limits.dailyEmailCap) return null;
  // ponytail: scans the 50 oldest; fine while the queue is small, page through it if it ever isn't.
  const rows = await db
    .select({ msg: outreachMessages, lead: leads })
    .from(outreachMessages)
    .innerJoin(leads, eq(leads.id, outreachMessages.leadId))
    .where(
      and(
        eq(outreachMessages.status, "queued"),
        eq(outreachMessages.channel, "email"),
        or(isNull(outreachMessages.sendAfter), lte(outreachMessages.sendAfter, sql`now()`)),
      ),
    )
    // Demo-view follow-ups first: they're the newest rows, and oldest-first left them behind a long backlog.
    .orderBy(sql`${outreachMessages.sendAfter} is null`, asc(outreachMessages.createdAt))
    .limit(50);
  for (const { msg, lead } of rows) {
    // An address no longer on the lead bounced (the inbox job drops it).
    const bounced = ![...lead.emails, lead.primaryEmail].some((e) => e?.toLowerCase() === msg.recipient?.toLowerCase());
    if (bounced || DROP_QUEUED.has(lead.status) || (await isSuppressed([msg.recipient, ...lead.emails, lead.primaryEmail, lead.domain]))) {
      await db.update(outreachMessages).set({ status: "skipped", error: `Dropped: lead is ${lead.status}, unsubscribed or the address bounced` }).where(eq(outreachMessages.id, msg.id));
      continue;
    }
    if (!inSendWindow(new Date(), limits, leadTimeZone(lead.address))) continue;
    // Taken only now, so a queue with nothing sendable doesn't use up a sender's slot.
    const slot = await emailSlot(settings);
    if (!slot.via) return null;

    const followUp = msg.sendAfter !== null;
    const thread = followUp ? await threadHeaders(lead.id, msg.recipient!) : undefined;
    const { messageId, error } = await deliverEmail(lead.id, msg.recipient!, msg.subject ?? "", msg.body, settings, slot.via, thread);
    await db
      .update(outreachMessages)
      .set({ status: error ? "failed" : "sent", providerMessageId: messageId, error, dryRun: env.OUTREACH_DRY_RUN, sentAt: error ? null : new Date() })
      .where(eq(outreachMessages.id, msg.id));
    if (error) {
      await logEvent(lead.id, "outreach", "email_failed", `Queued email to ${msg.recipient} failed: ${error}`);
      return "failed";
    }
    // A handed-off or failed lead is now contacted; a contacted one just gets the event.
    if (lead.status === "contacted") await logEvent(lead.id, "outreach", followUp ? "follow_up_sent" : "email_sent", `${followUp ? "Demo-view follow-up" : "Queued email"} sent to ${msg.recipient}${thread ? " (same thread)" : ""}`);
    else await transitionLead(lead, "contacted", { stage: "outreach", message: `Contacted by email (queued, sent to ${msg.recipient})`, patch: { contactMethod: "email", contactedAt: new Date() } });
    return "sent";
  }
  return null;
}

/** In-Reply-To / References to the first real email we sent this address, so the follow-up lands in its thread. */
async function threadHeaders(leadId: number, to: string): Promise<Record<string, string> | undefined> {
  const [first] = await db
    .select({ id: outreachMessages.providerMessageId })
    .from(outreachMessages)
    .where(
      and(
        eq(outreachMessages.leadId, leadId),
        eq(outreachMessages.channel, "email"),
        eq(outreachMessages.status, "sent"),
        isNull(outreachMessages.sendAfter),
        sql`lower(${outreachMessages.recipient}) = ${to.toLowerCase()}`,
        like(outreachMessages.providerMessageId, "<%>"),
      ),
    )
    .orderBy(asc(outreachMessages.sentAt))
    .limit(1);
  return first?.id ? { "In-Reply-To": first.id, References: first.id } : undefined;
}

/** The demo-view follow-up waits this long after the first real view, so it doesn't read as tracking. */
export const FOLLOW_UP_DELAY_MS = 2 * 60 * 60_000;

/** Who gets the demo-view follow-up: a contacted lead (not replied/closed/unsubscribed) with an email, once. */
export function wantsViewFollowUp(lead: Pick<Lead, "status" | "followUpQueuedAt" | "primaryEmail" | "emails">): boolean {
  return lead.status === "contacted" && !lead.followUpQueuedAt && !!recipientEmail(lead);
}

/**
 * A real demo view: queue one follow-up email for FOLLOW_UP_DELAY_MS from now. The outreach job sends it like any held
 * email (sendQueuedEmail): auto-email, daily email cap, sender gaps, the lead's send window and dry run all apply, and
 * it's dropped if they reply, unsubscribe or the address bounces first. Form-only leads get it too when they have an email.
 */
export async function queueViewFollowUp(lead: Lead): Promise<boolean> {
  if (!wantsViewFollowUp(lead)) return false;
  const settings = await getSettings();
  if (!settings.limits.useEmail) return false;
  const to = recipientEmail(lead)!;
  if (await isSuppressed([to, ...lead.emails, lead.primaryEmail, lead.domain])) return false;
  // Claim first: two views at once still queue one email.
  const [claimed] = await db
    .update(leads)
    .set({ followUpQueuedAt: new Date() })
    .where(and(eq(leads.id, lead.id), isNull(leads.followUpQueuedAt), eq(leads.status, "contacted")))
    .returning({ id: leads.id });
  if (!claimed) return false;
  const [first] = await db
    .select({ subject: outreachMessages.subject })
    .from(outreachMessages)
    .where(and(eq(outreachMessages.leadId, lead.id), eq(outreachMessages.channel, "email"), eq(outreachMessages.status, "sent"), sql`lower(${outreachMessages.recipient}) = ${to.toLowerCase()}`))
    .orderBy(asc(outreachMessages.sentAt))
    .limit(1);
  const { subject, body } = renderFollowUp(lead, settings, first?.subject);
  const sendAfter = new Date(Date.now() + FOLLOW_UP_DELAY_MS);
  await db.insert(outreachMessages).values({
    leadId: lead.id,
    channel: "email",
    status: "queued",
    recipient: to,
    subject,
    body,
    dryRun: env.OUTREACH_DRY_RUN,
    generatedBy: "template",
    sendAfter,
    error: "Held: follow-up after the demo was viewed",
  });
  await logEvent(lead.id, "outreach", "follow_up_queued", `Follow-up to ${to} queued: they opened the demo. Goes out after ${sendAfter.toISOString().slice(11, 16)} UTC, in their send window`);
  return true;
}

async function tryEmail(lead: Lead, draft: Draft, settings: Settings, via?: EmailRoute): Promise<Attempt> {
  const to = recipientEmail(lead)!;
  const { subject, body } = draft;
  const { messageId, error } = await deliverEmail(lead.id, to, subject, body, settings, via);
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
  return error ? { ok: false, error, permanent: error === NO_MX, detail } : { ok: true, detail: { ...detail, messageId } };
}

/** Timeline data saying who wrote the copy, and why the AI draft was dropped if it was. */
function copyDetail(draft: Draft): Record<string, unknown> {
  return { generatedBy: draft.generatedBy, aiFallbackReason: draft.fallbackReason, variant: draft.variant };
}
