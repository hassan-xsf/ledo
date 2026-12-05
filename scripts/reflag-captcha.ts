import "@/lib/load-env";
import { load } from "cheerio";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, pgLocks } from "@/db";
import { leads, outreachMessages, type Lead } from "@/db/schema";
import { transitionLead } from "@/lib/pipeline/leads";
import { detectContactForms, pickBestForm, PASSIVE_RECAPTCHA } from "@/lib/scraper/forms";
import type { ContactForm } from "@/lib/types";

/**
 * Send handoff leads back to the bot when a person isn't actually needed:
 *  - flagged "recaptcha" at scrape time, but the form has nothing to tick (v3 / invisible);
 *  - the bot gave up for a reason worth another go (form moved, timeout, nothing submitted).
 * Leads where the bot itself met a captcha, or the site rejected / may already have got the message, stay put.
 * Pages are fetched up to 3 passes; one that never loads still goes to the bot, which renders it and refuses a visible
 * captcha right before submitting (outreach/form.ts), so a wrong guess just lands back in handoff. Dry by default.
 *
 *   npx tsx scripts/reflag-captcha.ts [--apply] [--limit N]
 */
const apply = process.argv.includes("--apply");
const limitArg = process.argv.indexOf("--limit");
const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) : 10_000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const PASSES = 3;

const rows = await db
  .select()
  .from(leads)
  .where(
    and(
      eq(leads.status, "handoff"),
      isNull(leads.claimedBy),
      sql`${leads.contactForm} is not null`,
      sql`(
        (${leads.lastError} like 'Contact form has a captcha%' and ${leads.contactForm}->>'captchaType' in ('recaptcha', ${PASSIVE_RECAPTCHA}))
        or ${leads.lastError} like 'form: form_not_found%'
        or ${leads.lastError} like 'form: error:%'
        or ${leads.lastError} like 'form: no_request_sent%'
      )`,
    ),
  )
  .limit(limit);

async function recheck(lead: Lead): Promise<{ form: ContactForm | null } | null> {
  const old = lead.contactForm!;
  try {
    const res = await fetch(old.pageUrl, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const forms = detectContactForms(load(await res.text()), old.pageUrl);
    return { form: forms.find((f) => f.selector === old.selector) ?? pickBestForm(forms) };
  } catch {
    return null;
  }
}

const tally: Record<string, number> = {};
const moved: number[] = [];
const toBot = async (lead: Lead, form: ContactForm, why: string) => {
  moved.push(lead.id);
  tally[why] = (tally[why] ?? 0) + 1;
  if (!apply) return;
  // The held email is queued again on the next outreach run; drop the old copy so it can't go out twice.
  await db.delete(outreachMessages).where(and(eq(outreachMessages.leadId, lead.id), eq(outreachMessages.status, "queued")));
  await transitionLead(lead, "demo_ready", { stage: "outreach", message: `Back to the bot: ${why}`, patch: { contactForm: form } });
};

let pending = rows;
for (let pass = 1; pass <= PASSES && pending.length; pass++) {
  const failed: Lead[] = [];
  const queue = [...pending];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let lead = queue.shift(); lead; lead = queue.shift()) {
        const got = await recheck(lead);
        if (!got) failed.push(lead);
        else if (!got.form) await toBot(lead, { ...lead.contactForm!, hasCaptcha: false }, "form not in static HTML; bot renders it");
        else if (got.form.hasCaptcha) tally[`stays: ${got.form.captchaType}`] = (tally[`stays: ${got.form.captchaType}`] ?? 0) + 1;
        else await toBot(lead, got.form, got.form.captchaType ? "passive reCAPTCHA only" : "no captcha on the form");
      }
    }),
  );
  console.log(`pass ${pass}: ${pending.length - failed.length} checked, ${failed.length} didn't load`);
  pending = failed;
}
for (const lead of pending) await toBot(lead, { ...lead.contactForm!, hasCaptcha: false }, "page didn't load here; bot renders it");

console.table(tally);
console.log(`${apply ? "Moved" : "Would move"} ${moved.length} of ${rows.length} to demo_ready${apply ? "" : " (dry run; add --apply)"}`);
await pgLocks.end?.();
process.exit(0);
