import type { CheerioAPI } from "cheerio";
import { findJsonLdValues, jsonLdObjects, visibleText } from "./html";

const EMAIL_RE = /[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}/gi;
const EMAIL_EXACT = /^[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** "name [at] domain [dot] com", "name(at)domain(dot)com", "name at domain dot com". */
const OBFUSCATED_RE =
  /([a-z0-9][a-z0-9._+-]{0,63})\s*(\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\}|\s+at\s+)\s*([a-z0-9-]+(?:(?:\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\})\s*|\s+dot\s+|\.)[a-z0-9-]+)+)/gi;

const FILE_SUFFIX = /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp|tiff?|css|js|json|mp4|webm|woff2?|ttf|eot|pdf)$/;

const JUNK_DOMAINS = new Set([
  "example.com", "example.org", "example.net", "domain.com", "email.com", "yourdomain.com",
  "yoursite.com", "yourcompany.com", "company.com", "website.com", "mysite.com", "mydomain.com",
  "site.com", "test.com", "address.com", "placeholder.com", "sentry.io", "wixpress.com",
  "schema.org", "w3.org", "wordpress.org", "wordpress.com", "gravatar.com", "jquery.com",
  "sentry-next.wixpress.com", "godaddy.com", "squarespace.com", "wix.com", "weebly.com",
]);

const JUNK_LOCALS = new Set([
  "your", "you", "youremail", "your.email", "your-email", "yourname", "your.name", "name", "email",
  "user", "username", "someone", "somebody", "john", "johndoe", "john.doe", "jane", "janedoe",
  "jane.doe", "test", "example", "sample", "firstname", "lastname", "firstname.lastname",
  "first.last", "abc", "xyz", "noreply", "no-reply", "no_reply", "donotreply", "do-not-reply",
  "mailer-daemon", "wordpress",
]);

/** Generic inbox names, best first. */
const ROLE_LOCALS = [
  "info", "contact", "hello", "office", "sales", "enquiries", "inquiries", "enquiry", "inquiry",
  "admin", "service", "services", "support", "mail", "team", "quotes", "estimates", "booking",
];

const FREE_PROVIDERS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com",
  "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "protonmail.com", "proton.me",
  "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "bellsouth.net", "cox.net", "charter.net",
]);

/** Lowercased address if it looks like a real, contactable mailbox; otherwise null. */
export function cleanEmail(raw: string): string | null {
  const email = raw
    .trim()
    .toLowerCase()
    .replace(/^mailto:/, "")
    .replace(/[.,;:]+$/, "");
  if (email.length > 80 || !EMAIL_EXACT.test(email)) return null;
  const [local, domain] = email.split("@");
  if (FILE_SUFFIX.test(email) || /@\d+x\./.test(email)) return null;
  if (local.includes("..") || local.endsWith(".")) return null;
  if (JUNK_LOCALS.has(local) || /^[a-f0-9]{16,}$/.test(local)) return null;
  if (JUNK_DOMAINS.has(domain) || [...JUNK_DOMAINS].some((d) => domain.endsWith(`.${d}`))) return null;
  if (/sentry|wixpress|cloudflare/.test(domain)) return null;
  return email;
}

/** Decode Cloudflare's email protection: first byte is the XOR key. */
export function decodeCfEmail(hex: string): string | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length < 4 || hex.length % 2) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

function fromMailto(href: string): string[] {
  let value = href.replace(/^mailto:/i, "").split("?")[0];
  try {
    value = decodeURIComponent(value);
  } catch {
    // keep raw value
  }
  return value.split(/[,;]/);
}

/** Undo the escaping that hides addresses in raw HTML/JS (entities, %-encoding, \u escapes). */
function deobfuscateSource(html: string): string {
  return html
    .replace(/&#0*64;|&#x0*40;|&commat;/gi, "@")
    .replace(/%40/g, "@")
    .replace(/\\u00[0-9a-f]{2}|\\[nrt]|%[0-9a-f]{2}/gi, " ");
}

function fromObfuscatedText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(OBFUSCATED_RE)) {
    const [, local, at, domainPart] = m;
    const plainAt = !/[[({]/.test(at);
    // " at " alone is too common in prose; require a spelled-out "dot" too.
    if (plainAt && !/\bdot\b/i.test(domainPart)) continue;
    const domain = domainPart.replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\s+dot\s+)\s*/gi, ".");
    out.push(`${local}@${domain.replace(/\s+/g, "")}`);
  }
  return out;
}

const onSite = (domain: string, siteDomain: string) =>
  domain === siteDomain || domain.endsWith(`.${siteDomain}`) || siteDomain.endsWith(`.${domain}`);

/**
 * All plausible email addresses on a page, in document order, deduped and lowercased. With `siteDomain`, an address
 * found only in raw source (CSS/JS: font licences, theme/builder credits) is kept only if it's on the site or webmail.
 */
export function extractEmails($: CheerioAPI, html: string, siteDomain?: string): string[] {
  const raw: string[] = [];

  $('a[href^="mailto:" i]').each((_, el) => {
    raw.push(...fromMailto($(el).attr("href") ?? ""));
  });
  $("[data-cfemail]").each((_, el) => {
    const decoded = decodeCfEmail($(el).attr("data-cfemail") ?? "");
    if (decoded) raw.push(decoded);
  });
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const decoded = decodeCfEmail(($(el).attr("href") ?? "").split("#")[1] ?? "");
    if (decoded) raw.push(decoded);
  });
  for (const obj of jsonLdObjects($)) raw.push(...findJsonLdValues(obj, "email"));

  const text = visibleText($, $.root().get(0)!);
  raw.push(...fromObfuscatedText(text));
  raw.push(...(text.match(EMAIL_RE) ?? []));
  for (const e of deobfuscateSource(html).match(EMAIL_RE) ?? []) {
    const domain = e.toLowerCase().split("@")[1] ?? "";
    if (!siteDomain || onSite(domain, siteDomain) || FREE_PROVIDERS.has(domain)) raw.push(e);
  }

  const seen = new Set<string>();
  for (const candidate of raw) {
    const email = cleanEmail(candidate);
    if (email) seen.add(email);
  }
  return [...seen];
}

function emailScore(email: string, siteDomain: string): number {
  const [local, domain] = email.split("@");
  let score = 0;
  if (onSite(domain, siteDomain)) score += 100;
  const role = ROLE_LOCALS.indexOf(local);
  if (role >= 0) score += 50 - role;
  if (FREE_PROVIDERS.has(domain)) score += 10;
  return score;
}

/**
 * Best address first: the site's own domain, then generic inboxes (info@,
 * contact@…), then free webmail. Ties keep discovery order.
 */
export function rankEmails(emails: string[], siteDomain: string): string[] {
  return emails
    .map((email, i) => ({ email, i, score: emailScore(email, siteDomain) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((e) => e.email);
}
