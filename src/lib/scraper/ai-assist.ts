import { z } from "zod";
import { askJson } from "@/providers/ai";
import type { ContactForm, ContactFormFieldRole } from "@/lib/types";
import type { CrawledPage } from "./crawl";
import { absoluteUrl, cleanText, isSameSite } from "./html";

/**
 * AI help for Phase 1, used only where the rules leave a gap:
 * pages the crawler didn't think to visit, forms whose fields it couldn't
 * label, and sites with more than one plausible contact form.
 */

const ROLES = [
  "name", "first_name", "last_name", "email", "phone", "company", "website",
  "subject", "message", "consent", "unknown",
] as const satisfies readonly ContactFormFieldRole[];

const SKIP_EXT_RE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mp3)(\?|$)/i;
const CONTACT_WORDS_RE = /contact|quote|estimate|reach|touch|enquir|inquir|book|consult|request|free-?quote|get-?started/i;

export interface SiteLink {
  url: string;
  text: string;
}

/** URL identity ignoring scheme, www, hash and trailing slash. */
export function pageKey(url: string): string {
  return url.replace(/#.*$/, "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase();
}

/** Same-site links across the crawled pages that weren't visited yet. */
export function unvisitedLinks(pages: CrawledPage[], domain: string, limit = 40): SiteLink[] {
  const seen = new Set(pages.map((p) => pageKey(p.url)));
  const links: SiteLink[] = [];
  for (const page of pages) {
    page.$("a[href]").each((_, a) => {
      if (links.length >= limit) return false;
      const url = absoluteUrl(page.$(a).attr("href"), page.url)?.replace(/#.*$/, "");
      if (!url || !/^https?:/i.test(url) || SKIP_EXT_RE.test(url) || !isSameSite(url, domain)) return;
      const key = pageKey(url);
      if (seen.has(key)) return;
      seen.add(key);
      links.push({ url, text: cleanText(page.$(a).text()).slice(0, 60) });
    });
  }
  return links;
}

/** Pick up to `max` links most likely to lead to a contact form. */
export async function suggestContactPages(siteName: string, links: SiteLink[], max = 2): Promise<string[]> {
  if (links.length === 0) return [];
  const result = await askJson({
    task: "pick_contact_pages",
    system:
      "You help find a small business's contact form. Given links from their website, choose the pages most likely to contain a form for sending the business a message (contact, quote, estimate, booking). Never choose blog posts, galleries, legal pages or social profiles.",
    user: `Website: ${siteName}\nPick at most ${max}. Return {"indexes": number[]} using the numbers below, best first. Return an empty list if none fit.\n\n${links
      .map((l, i) => `${i}. ${l.text || "(no text)"} -> ${l.url}`)
      .join("\n")}`,
    schema: z.object({ indexes: z.array(z.number().int()) }),
    mock: () => ({
      indexes: links
        .map((l, i) => ({ i, hit: CONTACT_WORDS_RE.test(`${l.text} ${l.url}`) }))
        .filter((l) => l.hit)
        .map((l) => l.i),
    }),
    maxTokens: 100,
  });
  return (result?.indexes ?? [])
    .filter((i) => i >= 0 && i < links.length)
    .slice(0, max)
    .map((i) => links[i].url);
}

const MOCK_ROLE_HINTS: [RegExp, ContactFormFieldRole][] = [
  [/how can we help|project|tell us|describe|details|comment|inquiry|enquiry|question/i, "message"],
  [/full name|your name|^name$/i, "name"],
  [/e-?mail/i, "email"],
  [/tel|mobile|cell|phone/i, "phone"],
  [/business|organi[sz]ation|company/i, "company"],
];

/** Label the fields the rules marked `unknown`. Returns the form unchanged when there's nothing to do. */
export async function labelUnknownFields(form: ContactForm): Promise<ContactForm> {
  const unknown = form.fields.map((f, index) => ({ f, index })).filter(({ f }) => f.role === "unknown");
  if (unknown.length === 0) return form;

  const describe = ({ f, index }: (typeof unknown)[number]) =>
    `${index}. type=${f.type} name=${f.name ?? "-"} label=${JSON.stringify(f.label ?? "")}${f.required ? " required" : ""}${
      f.options?.length ? ` options=${JSON.stringify(f.options.slice(0, 8))}` : ""
    }`;

  const result = await askJson({
    task: "label_form_fields",
    system: `You classify fields of a website contact form so a person's details can be filled in. Roles: ${ROLES.join(", ")}. "consent" is an agree/privacy/opt-in checkbox. Use "unknown" for anything else (address, budget, how-did-you-hear, dates, service pickers).`,
    user: `Form on ${form.pageUrl}. Fields to classify:\n${unknown.map(describe).join("\n")}\n\nReturn {"fields": [{"index": number, "role": string}]}.`,
    schema: z.object({ fields: z.array(z.object({ index: z.number().int(), role: z.enum(ROLES) })) }),
    mock: () => ({
      fields: unknown.flatMap(({ f, index }) => {
        const hint = `${f.label ?? ""} ${f.name ?? ""}`;
        const role = MOCK_ROLE_HINTS.find(([re]) => re.test(hint))?.[1];
        return role ? [{ index, role }] : [];
      }),
    }),
    maxTokens: 300,
  });
  if (!result) return form;

  const roles = new Map(result.fields.map((f) => [f.index, f.role]));
  return {
    ...form,
    fields: form.fields.map((f, i) => (f.role === "unknown" && roles.has(i) ? { ...f, role: roles.get(i)! } : f)),
  };
}

/** Choose between several captcha-free forms. Returns an index into `forms`, or null to keep the rule-based pick. */
export async function chooseContactForm(forms: ContactForm[]): Promise<number | null> {
  if (forms.length < 2) return null;
  const result = await askJson({
    task: "choose_contact_form",
    system:
      "Several forms were found on a small business's website. Choose the one a prospective customer would use to send the business a general message or quote request. Avoid newsletter, job application, review, payment and login forms.",
    user: `${forms
      .map(
        (f, i) =>
          `${i}. page=${f.pageUrl} fields=[${f.fields.map((x) => x.label || x.name || x.type).join(", ")}]`,
      )
      .join("\n")}\n\nReturn {"index": number}.`,
    schema: z.object({ index: z.number().int() }),
    mock: () => null,
    maxTokens: 50,
  });
  return result && result.index >= 0 && result.index < forms.length ? result.index : null;
}
