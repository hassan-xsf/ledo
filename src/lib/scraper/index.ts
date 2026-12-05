import type { Lead } from "@/db/schema";
import { acceptsMail } from "@/lib/outreach/email";
import { claimLeads, isSuppressed, recordFailure, transitionLead } from "@/lib/pipeline/leads";
import { syncOfferMode } from "@/lib/pipeline/offer-mode";
import { aiAvailable } from "@/providers/ai";
import { getSetting } from "@/lib/settings";
import type { JobOptions, JobResult } from "@/lib/types";
import { SiteUnreachableError } from "./crawl";
import { scrapeSite, type ScrapeResult } from "./scrape";

export { scrapeSite, type ScrapeResult } from "./scrape";

const CONCURRENCY = 3;

/** Run `fn` over `items` with at most `limit` in flight. */
async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function summarise(result: ScrapeResult): string {
  const found: string[] = [];
  if (result.emails.length) found.push(`${result.emails.length} email${result.emails.length > 1 ? "s" : ""} (${result.primaryEmail})`);
  if (result.contactForm) {
    const captcha = result.contactForm.hasCaptcha ? `, ${result.contactForm.captchaType ?? "captcha"}` : "";
    found.push(`contact form on ${new URL(result.contactForm.pageUrl).pathname}${captcha}`);
  }
  return `Found ${found.join(" and ")} across ${result.pagesCrawled.length} page(s)`;
}

/** Scrape one claimed lead and move it to qualified / disqualified / suppressed. */
async function scrapeLead(lead: Lead, useAi: boolean, useEmail: boolean, lean: boolean) {
  if (await isSuppressed([lead.domain])) {
    await transitionLead(lead, "suppressed", { stage: "scrape", message: "Domain is on the suppression list" });
    return;
  }

  let result: ScrapeResult;
  try {
    result = await scrapeSite(lead.websiteUrl, {}, { useAi, lean });
  } catch (err) {
    if (!(err instanceof SiteUnreachableError)) throw err;
    await transitionLead(lead, "disqualified", { stage: "scrape", message: `Site unreachable: ${err.message}` });
    return;
  }
  // Emails on a domain with no mail server never arrive (Gmail retries 2 days, then bounces): drop them here.
  const dead = new Set<string>();
  for (const dom of new Set(result.emails.map((e) => e.split("@")[1]?.toLowerCase() ?? ""))) if (!(await acceptsMail(`x@${dom}`))) dead.add(dom);
  if (dead.size) {
    const emails = result.emails.filter((e) => !dead.has(e.split("@")[1]?.toLowerCase() ?? ""));
    result = { ...result, emails, primaryEmail: result.primaryEmail && emails.includes(result.primaryEmail) ? result.primaryEmail : (emails[0] ?? null) };
  }
  const data = {
    pagesCrawled: result.pagesCrawled,
    finalUrl: result.finalUrl,
    emails: result.emails,
    formsFound: result.forms.length,
    hasCaptcha: result.contactForm?.hasCaptcha ?? null,
    siteScore: result.siteAudit?.score ?? null,
  };
  const scraped = {
    branding: result.branding,
    phone: lead.phone || result.phone,
    siteAudit: result.siteAudit ?? lead.siteAudit,
    scrapedAt: new Date(),
  };

  if (await isSuppressed([lead.domain, result.domain, ...result.emails])) {
    await transitionLead(lead, "suppressed", {
      stage: "scrape",
      message: "Site or one of its emails is on the suppression list",
      patch: scraped,
      data,
    });
    return;
  }

  if (result.blockedByRobots) {
    await transitionLead(lead, "disqualified", {
      stage: "scrape",
      message: "Blocked by robots.txt",
      patch: scraped,
      data,
    });
    return;
  }

  // A captcha form still counts: outreach hands it to a person in the extension.
  if (!result.contactForm && !(useEmail && result.primaryEmail)) {
    await transitionLead(lead, "disqualified", {
      stage: "scrape",
      message: result.primaryEmail ? "Email only, no contact form (email is off: Settings → Limits)" : "No email or contact form found",
      patch: scraped,
      data,
    });
    return;
  }

  await transitionLead(lead, "qualified", {
    stage: "scrape",
    message: summarise(result),
    patch: {
      ...scraped,
      emails: result.emails,
      primaryEmail: result.primaryEmail,
      contactForm: result.contactForm,
    },
    data,
  });
}

/** Phase 1b: crawl discovered leads' websites and qualify them. */
export async function runScrapeJob(opts: JobOptions = {}): Promise<JobResult> {
  const [limits, ai, offer] = await Promise.all([getSetting("limits"), getSetting("ai"), getSetting("offer")]);
  const useAi = ai.assistForms && aiAvailable();
  const batch = await claimLeads("discovered", opts.limit ?? limits.scrapeBatch, opts.leadId);
  // Products mode has no build step: qualified leads (this run's and any left over) are ready to pitch.
  const sync = async () => (offer.mode === "products" ? syncOfferMode("products") : 0);
  if (batch.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: `No leads waiting to be scraped${(await sync()) ? "; leftover qualified leads moved to ready" : ""}` };

  let succeeded = 0;
  let failed = 0;
  const outcomes: string[] = [];
  await eachLimit(batch, CONCURRENCY, async (lead) => {
    try {
      await scrapeLead(lead, useAi, limits.useEmail, offer.mode === "products");
      succeeded++;
    } catch (err) {
      failed++;
      outcomes.push(`${lead.domain}: ${err instanceof Error ? err.message : String(err)}`);
      try {
        await recordFailure(lead, "scrape", err);
      } catch {
        // The lock expires after LOCK_TTL, so the lead will be retried anyway.
      }
    }
  });

  await sync();
  const message = [`Scraped ${succeeded}/${batch.length} lead(s)`, ...outcomes].join("; ");
  return { processed: batch.length, succeeded, failed, message };
}
