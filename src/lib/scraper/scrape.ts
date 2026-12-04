import * as cheerio from "cheerio";
import { aiAvailable } from "@/providers/ai";
import { env } from "@/lib/env";
import type { Branding, ContactForm, SiteAudit } from "@/lib/types";
import { chooseContactForm, labelUnknownFields, pageKey, suggestContactPages, unvisitedLinks } from "./ai-assist";
import { brandStylesheets, extractBranding, extractPhone, mergeBranding } from "./branding";
import { crawlSite, fetchResource, type CrawledPage, type CrawlOptions } from "./crawl";
import { extractEmails, rankEmails } from "./emails";
import { detectContactForms, pickBestForm } from "./forms";
import { isSameSite } from "./html";
import type { RobotsRules } from "./robots";
import { auditSite, httpsWorks } from "./site-audit";

export interface ScrapeResult {
  url: string;
  /** Homepage URL after redirects. */
  finalUrl: string;
  domain: string;
  pagesCrawled: string[];
  blockedByRobots: boolean;
  /** Ranked best first. */
  emails: string[];
  primaryEmail: string | null;
  contactForm: ContactForm | null;
  /** Every contact form seen, across pages. */
  forms: ContactForm[];
  branding: Branding;
  phone: string | null;
  /** Homepage redesign audit; null when the homepage wasn't fetched (robots). */
  siteAudit: SiteAudit | null;
}

export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export function defaultOptions(): CrawlOptions {
  return {
    userAgent: env.SCRAPER_USER_AGENT,
    timeoutMs: env.SCRAPER_TIMEOUT_MS,
    maxPages: env.SCRAPER_MAX_PAGES,
    maxBytes: DEFAULT_MAX_BYTES,
  };
}

/** Fetch one page the AI suggested, with the same robots/same-site rules as the crawl. */
async function fetchExtraPage(
  url: string,
  domain: string,
  robots: RobotsRules,
  opts: CrawlOptions,
): Promise<CrawledPage | null> {
  if (!robots.isAllowed(url)) return null;
  try {
    const res = await fetchResource(url, opts);
    if (res.status >= 400 || !res.body || !isSameSite(res.url, domain)) return null;
    return { url: res.url, html: res.body, $: cheerio.load(res.body) };
  } catch {
    return null;
  }
}

/** Rule-based pick, with the AI breaking ties between captcha-free forms and labelling unclear fields. */
async function bestForm(forms: ContactForm[], useAi: boolean): Promise<ContactForm | null> {
  let form = pickBestForm(forms);
  if (!useAi || !form) return form;
  const usable = forms.filter((f) => !f.hasCaptcha);
  const choice = await chooseContactForm(usable);
  if (choice !== null) form = usable[choice];
  return labelUnknownFields(form);
}

/**
 * Crawl a business website and pull out emails, the best contact form and
 * branding. No database access. Throws if the homepage can't be fetched.
 * With `useAi`, the in-house model fills gaps the rules leave (see ai-assist.ts).
 * `lean` (products mode, no demo to build): no stylesheet downloads or site audit, and only the socials are kept.
 */
export async function scrapeSite(
  url: string,
  options: Partial<CrawlOptions> = {},
  { useAi = aiAvailable(), lean = false }: { useAi?: boolean; lean?: boolean } = {},
): Promise<ScrapeResult> {
  const opts = { ...defaultOptions(), ...options };
  const crawl = await crawlSite(url, opts);
  const { pages, domain } = crawl;

  const emails = new Set<string>();
  const forms: ContactForm[] = [];
  let phone: string | null = null;
  const extract = (page: CrawledPage) => {
    for (const email of extractEmails(page.$, page.html, domain)) emails.add(email);
    forms.push(...detectContactForms(page.$, page.url));
    phone ??= extractPhone(page.$);
  };
  pages.forEach(extract);

  if (useAi && pages.length > 0 && !forms.some((f) => !f.hasCaptcha)) {
    const links = unvisitedLinks(pages, domain);
    for (const pageUrl of await suggestContactPages(domain, links)) {
      const page = await fetchExtraPage(pageUrl, domain, crawl.robots, opts);
      // A suggested link can redirect to a page the crawl already has.
      if (!page || pages.some((p) => pageKey(p.url) === pageKey(page.url))) continue;
      pages.push(page);
      extract(page);
    }
  }

  let branding: Branding = {};
  let siteAudit: SiteAudit | null = null;
  const [home, ...rest] = pages;
  if (home) {
    const stylesheets: string[] = [];
    for (const href of lean ? [] : brandStylesheets(home.$, home.url, domain)) {
      if (!crawl.robots.isAllowed(href)) continue;
      try {
        const res = await fetchResource(href, opts, "text/css,*/*;q=0.1");
        if (res.status < 400 && res.body) stylesheets.push(res.body);
      } catch {
        // Colours from inline styles are enough without it.
      }
    }
    branding = extractBranding(home.$, home.url, stylesheets);
    if (!lean) siteAudit = auditSite(home, home.url.startsWith("http:") ? await httpsWorks(home.url, opts) : undefined);
    for (const page of rest) {
      const { socials, services } = extractBranding(page.$, page.url);
      branding = mergeBranding(branding, { socials, services });
    }
  }

  if (lean) branding = branding.socials ? { socials: branding.socials } : {};
  const ranked = rankEmails([...emails], domain);
  return {
    url,
    finalUrl: crawl.finalUrl,
    domain,
    pagesCrawled: pages.map((p) => p.url),
    blockedByRobots: crawl.blockedByRobots,
    emails: ranked,
    primaryEmail: ranked[0] ?? null,
    contactForm: await bestForm(forms, useAi),
    forms,
    branding,
    phone,
    siteAudit,
  };
}
