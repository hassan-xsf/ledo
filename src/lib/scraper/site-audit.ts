import * as cheerio from "cheerio";
import type { CheerioAPI } from "cheerio";
import type { SiteAudit } from "@/lib/types";
import { fetchResource, type CrawlOptions } from "./crawl";
import { visibleText } from "./html";

type Issue = SiteAudit["issues"][number];

/** Tools whose vendor stopped them: a fact, not an opinion. */
const DISCONTINUED: [RegExp, string][] = [
  [/frontpage/i, "Microsoft FrontPage, which Microsoft discontinued in 2006"],
  [/\biweb\b/i, "Apple iWeb, which Apple discontinued in 2011"],
  [/adobe muse/i, "Adobe Muse, which Adobe discontinued in 2018"],
];

/** Budget builders: [asset host in the HTML, generator tag, name]. Asset hosts only, so a blog post mentioning Weebly doesn't count. */
const BUILDERS: [RegExp, RegExp, string][] = [
  [/(?!)/, /square online/i, "Square Online"], // also on editmysite.com, so name it before Weebly does
  [/editmysite\.com/i, /weebly/i, "Weebly"],
  [/img1\.wsimg\.com\/(isteam|blobby)/i, /go ?daddy|starfield/i, "GoDaddy website builder"],
  [/\.homestead\.com\//i, /homestead/i, "Homestead"],
  [/yolacdn\.net/i, /\byola\b/i, "Yola"],
];

// Bot walls, parked and suspended pages answer in place of the real homepage.
const NOT_THE_SITE = /robot challenge|checking your browser|just a moment|attention required|domain (?:is )?parked|parked domain|domain (?:is )?for sale|account suspended/i;
const GENERIC_TITLES = new Set(["home", "homepage", "home page", "untitled", "untitled document", "welcome", "index", "new page"]);

/** Highest year in "© 2015 - 2019" / "Copyright © 2017" notices, or null. Only years right after the symbol: "© Bob's, since 1998" is skipped. */
export function copyrightYear(text: string): number | null {
  let max: number | null = null;
  for (const m of text.matchAll(/(?:©|\(c\)|\bcopyright\b)[\s©]*((?:(?:19|20)\d{2}\s*(?:[-–—,]|to)\s*)*(?:19|20)\d{2})\b/gi)) {
    for (const y of m[1].match(/\d{4}/g) ?? []) max = Math.max(max ?? 0, Number(y));
  }
  return max;
}

/**
 * Score one homepage for "needs a redesign". Pure; `httpsOk` = false only when
 * the site is served over http and an https request failed outright.
 * Every issue text is a fact read off the page, safe to quote to the owner.
 * Null when the HTML isn't the business's page (bot wall, parked domain, bare redirect).
 */
export function auditSite(page: { url: string; html: string; $?: CheerioAPI }, httpsOk?: boolean, now = new Date()): SiteAudit | null {
  const { url, html } = page;
  const $ = page.$ ?? cheerio.load(html);
  const issues: Issue[] = [];
  const add = (code: string, weight: number, text: string) => issues.push({ code, weight, text });
  const generator = $('meta[name="generator" i]').map((_, el) => $(el).attr("content") ?? "").get().join(" ");
  const text = visibleText($, $("body").get());
  const lower = text.toLowerCase();
  const title = $("title").first().text().replace(/\s+/g, " ").trim();
  // A JS shell (little server-rendered text) can't be judged on its copy.
  const hasCopy = text.length >= 200;
  if (NOT_THE_SITE.test(title) || (!text && $('meta[http-equiv="refresh" i]').length)) return null;

  if (httpsOk === false && url.startsWith("http:")) add("no_https", 25, "the site isn't on HTTPS, so Chrome labels it \"Not secure\"");

  const viewport = $('meta[name="viewport" i]').attr("content") ?? "";
  // initial-scale alone (Duda) also fits the phone; an explicit pixel width doesn't.
  const fitsPhone = /device-width/i.test(viewport) || (/initial-scale/i.test(viewport) && !/width\s*=\s*\d/i.test(viewport));
  if (!fitsPhone && !$("frameset").length) add("no_viewport", 30, "the site doesn't scale to phones, so visitors have to pinch and zoom");

  // Elements only: script strings naming a .swf fallback (old video players) don't count.
  if ($('embed[src*=".swf" i], embed[type*="shockwave" i], object[data*=".swf" i], object[type*="shockwave" i]').length) {
    add("flash", 35, "part of the site uses Flash, which no browser has played since 2021");
  }
  if ($("frameset, frame").length) add("frames", 30, "the site is built with HTML frames, a 1990s technique that breaks on phones and in Google");

  const made = `${generator} ${/<meta[^>]+FrontPage\.Editor/i.test(html) ? "frontpage" : ""}`;
  const tool = DISCONTINUED.find(([re]) => re.test(made));
  if (tool) add("discontinued_tool", 25, `the site was made with ${tool[1]}`);

  const wp = generator.match(/wordpress (\d+)\.(\d+)/i);
  if (wp && Number(wp[1]) < 5) add("old_wordpress", 15, `the site runs WordPress ${wp[1]}.${wp[2]}, a version from before 2019`);

  const builder = BUILDERS.find(([asset, gen]) => asset.test(html) || gen.test(generator));
  if (builder) add("basic_builder", 10, `the site is built on a ${builder[2]} template`);
  const agency = text.match(/\b(?:powered|website|site|designed)\s+by\s+(hibu|thryv|yodle|web\.com|network solutions)\b/i);
  if (agency) add("agency_platform", 10, `the site is a template run by ${agency[1]}`);

  const legacy = [$("font").length >= 3, $("center").length > 0, $("marquee, blink").length > 0, $("table table").length > 0].filter(Boolean).length;
  if (legacy >= 2) add("legacy_markup", 15, "the site's code dates from the early 2000s (table layouts and font tags)");

  if ($("script[src]").toArray().some((el) => /jquery[.-]1\.\d|jquery(?:\.min)?\.js\?ver=1\./i.test($(el).attr("src") ?? ""))) {
    add("old_jquery", 5, "the site's scripts are from around 2016");
  }

  if (url.startsWith("https:") && $('script[src^="http:" i], iframe[src^="http:" i], link[rel="stylesheet" i][href^="http:" i]').length) {
    add("mixed_content", 10, "some of the page's files load over plain http, which browsers block");
  }

  // JS builders (Square Online) fill the title after load, so only server-rendered pages are judged.
  if (hasCopy && !title) add("no_title", 10, "the homepage has no title, so browser tabs and Google show a blank or generic name");
  else if (hasCopy && GENERIC_TITLES.has(title.toLowerCase())) add("generic_title", 5, `the homepage title is just "${title}", so Google results don't show the business name`);

  // An h1 like "New showroom coming soon" on a full page isn't a holding page.
  const holding = /under construction|coming soon|site is being (built|updated)/i;
  if (holding.test(title) || (!hasCopy && holding.test($("h1").first().text()))) add("under_construction", 30, "the homepage says it's under construction");
  if (/lorem ipsum|dolor sit amet/.test(lower)) add("placeholder_text", 25, "parts of the site still show placeholder text (\"Lorem ipsum\")");
  if (/just another wordpress site/i.test(`${title} ${text}`)) add("default_tagline", 20, "the site still shows WordPress's default tagline \"Just another WordPress site\"");

  if (hasCopy) {
    // A footer year filled in by script shows a stale placeholder in the raw HTML.
    const year = /getFullYear\s*\(/.test(html) ? null : copyrightYear(text);
    const age = year && year <= now.getFullYear() ? now.getFullYear() - year : 0;
    if (age >= 4) add("old_copyright", age >= 7 ? 20 : 15, `the footer still says © ${year}`);
  }

  issues.sort((a, b) => b.weight - a.weight);
  return { score: Math.min(100, issues.reduce((s, i) => s + i.weight, 0)), issues, checkedAt: now.toISOString() };
}

/** True when https://host answers; false when only http works. Only called for sites that ended on http. */
export async function httpsWorks(url: string, opts: Pick<CrawlOptions, "userAgent" | "timeoutMs">): Promise<boolean> {
  const u = new URL(url);
  u.protocol = "https:";
  try {
    await fetchResource(u.toString(), { ...opts, maxBytes: 4096 });
    return true;
  } catch {
    return false;
  }
}

/** Fetch a homepage and audit it (backfill path; the scrape job audits the page it already has). */
export async function auditHomepage(url: string, opts: Pick<CrawlOptions, "userAgent" | "timeoutMs" | "maxBytes">): Promise<SiteAudit> {
  const res = await fetchResource(/^https?:\/\//i.test(url) ? url : `https://${url}`, opts);
  if (res.status >= 400 || !res.body) throw new Error(`Homepage returned HTTP ${res.status}${res.body ? "" : " with no HTML"}`);
  const audit = auditSite({ url: res.url, html: res.body }, res.url.startsWith("http:") ? await httpsWorks(res.url, opts) : undefined);
  if (!audit) throw new Error("Homepage is a bot check or parked page, not the site");
  return audit;
}
