import { createHmac, timingSafeEqual } from "node:crypto";
import type { Lead } from "@/db/schema";
import { env } from "@/lib/env";
import { renderTemplate, type Settings } from "@/lib/settings";

export type TemplateLead = Pick<
  Lead,
  "id" | "businessName" | "demoUrl" | "niche" | "address" | "primaryEmail" | "emails"
>;

export interface RenderedMessage {
  subject: string;
  body: string;
}

// ── Unsubscribe tokens ───────────────────────────────────────────────────────
// Format: "<leadId>.<first 16 chars of base64url HMAC-SHA256(leadId)>", keyed
// by CRON_SECRET. Self-contained, so /u/[token] needs no lookup table.

const TOKEN_SIG_LENGTH = 16;

function tokenKey(): string {
  // Falls back to a fixed key so dev links still work; set CRON_SECRET in production.
  return env.CRON_SECRET || "ledo-unsubscribe";
}

function sign(leadId: number): string {
  return createHmac("sha256", tokenKey()).update(`unsubscribe:${leadId}`).digest("base64url").slice(0, TOKEN_SIG_LENGTH);
}

/** Opaque token for the lead's unsubscribe link, e.g. "42.Xk3v…". */
export function unsubscribeToken(leadId: number): string {
  return `${leadId}.${sign(leadId)}`;
}

/** True if `token` is the valid unsubscribe token for `leadId`. */
export function verifyUnsubscribeToken(leadId: number, token: string): boolean {
  const expected = Buffer.from(unsubscribeToken(leadId));
  const given = Buffer.from(token.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Lead id from a valid token, or null if malformed or the signature doesn't match. */
export function parseUnsubscribeToken(token: string): number | null {
  const match = /^(\d{1,12})\.[A-Za-z0-9_-]+$/.exec(token.trim());
  if (!match) return null;
  const leadId = Number(match[1]);
  return Number.isSafeInteger(leadId) && leadId > 0 && verifyUnsubscribeToken(leadId, token) ? leadId : null;
}

export function unsubscribeUrl(leadId: number): string {
  return `${env.APP_URL.replace(/\/+$/, "")}/u/${unsubscribeToken(leadId)}`;
}

// ── Template variables ──────────────────────────────────────────────────────

/** Mailbox names that are a role, not a person. */
const ROLE_MAILBOXES = new Set(
  (
    "info contact contacts hello hi hey howdy admin office mail email enquiries enquiry inquiries inquiry sales support " +
    "service services team help booking bookings bookkeeping quotes quote estimates estimate jobs careers hr " +
    "accounts accounting billing invoices orders shop store marketing media press web webmaster website noreply " +
    "no-reply reception frontdesk customerservice general business owner manager management design landscaping " +
    "lawn lawncare garden gardens schedule scheduling appointments projects work dispatch"
  ).split(" "),
);

/** Consonant pairs that can start an English first name ("Chris", "Brad"...). */
// shortcut: common US first names only; a real name not listed just gets "Hi <business> team", which is safe.
const FIRST_NAMES = new Set(
  `james john robert michael mike william bill will david dave richard rick joseph joe thomas tom tommy charles chuck christopher chris daniel dan danny matthew matt anthony tony mark donald don steven steve paul andrew andy joshua josh kenneth ken kevin brian george timothy tim ronald ron edward ed eddie jason jeff jeffrey ryan jacob jake gary nicholas nick eric jonathan jon stephen larry justin scott brandon benjamin ben samuel sam gregory greg alexander alex frank patrick pat raymond ray jack dennis jerry tyler aaron jose adam nathan nate henry douglas doug zachary zach peter kyle ethan walter noah jeremy christian keith roger terry gerald harold sean austin carl arthur lawrence jordan jesse dylan bryan billy bruce gabriel logan albert willie alan juan wayne elijah randy roy vincent ralph eugene russell bobby mason philip phil louis luis carlos miguel jorge pedro manuel ricardo antonio francisco javier alejandro rafael mario hector oscar sergio victor ruben eduardo fernando raul angel marco cody travis chad shane derek dustin brett troy todd marcus curtis craig darren dale glenn allen lee clay colby wade brad bradley tanner hunter chase cole blake luke caleb owen evan isaac ian liam lucas jared seth spencer trevor grant garrett mitchell max jimmy jim johnny randall rodney leo levi hank mary patricia jennifer jen linda elizabeth liz beth barbara susan sue jessica jess sarah karen nancy lisa betty margaret sandra ashley kimberly kim emily donna michelle carol amanda melissa deborah debbie stephanie rebecca becky sharon laura cynthia kathleen kathy amy angela shirley anna brenda pamela pam emma nicole helen samantha katherine kate katie christine debra rachel carolyn janet catherine maria heather diane ruth julie olivia joyce virginia victoria kelly lauren christina joan evelyn judith megan meg andrea cheryl hannah jacqueline martha gloria teresa ann sara madison frances kathryn janice jean abigail alice judy sophia grace denise amber doris marilyn danielle beverly isabella theresa diana natalie brittany charlotte marie kayla alexis lori tina tracy tammy crystal erin dana jill holly april monica wendy carmen rosa ana lucia sofia elena gabriela adriana veronica claudia leticia yolanda alicia brooke courtney lindsey kristen kristin tiffany vanessa erica gina jenna jenny molly paige morgan taylor shelby whitney robin dawn connie sherry stacy stacey tara misty leah ella mia ava chloe zoe lily avery riley jamie casey`.split(" "),
);

/**
 * Best-guess first name from an email address: "john.smith@" -> "John",
 * "mike@" -> "Mike". Returns null for role mailboxes ("info@"), initials
 * ("jsmith@") and anything matching the business name.
 */
export function guessFirstName(email: string | null | undefined, businessName = ""): string | null {
  if (!email) return null;
  const local = email.split("@")[0]?.toLowerCase().replace(/\+.*$/, "") ?? "";
  const parts = local.split(/[._-]+/).map((p) => p.replace(/\d+/g, "")).filter(Boolean);
  const candidate = parts[0];
  // "pumpkin@", "welcome@", "wpa.sprinklers@" read as words, not names: only greet a name we know is one.
  if (!candidate || !FIRST_NAMES.has(candidate) || ROLE_MAILBOXES.has(local)) return null;
  const businessWords = businessName.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && w !== "the" && w !== "and");
  if (businessWords.some((w) => w === candidate || candidate.startsWith(w) || w.startsWith(candidate))) return null;
  return candidate[0].toUpperCase() + candidate.slice(1);
}

const COUNTRIES = /^(usa?|u\.s\.a?\.?|united states( of america)?|uk|u\.k\.|united kingdom|england|scotland|wales|canada|australia|new zealand|ireland|germany|france|spain|italy|netherlands|south africa|india|uae)$/i;
const US_STATE = /^[A-Z]{2}$/;
const POSTCODE_TOKEN = /\d/;

/**
 * City from a one-line address: "12 Oak St, Austin, TX 78701, USA" -> "Austin",
 * "5 High St, Leeds LS1 4AB, UK" -> "Leeds". Null when unsure.
 */
export function parseCity(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && COUNTRIES.test(parts[parts.length - 1])) parts.pop();
  if (parts.length < 2) return null;

  const last = parts[parts.length - 1];
  const words = last.split(/\s+/).filter((w) => !POSTCODE_TOKEN.test(w));
  // "Austin TX 78701" in one part: drop the trailing state code.
  if (words.length > 1 && US_STATE.test(words[words.length - 1])) words.pop();
  // "TX 78701" or "78701": the city is the previous part.
  if (words.length === 0 || (words.length === 1 && US_STATE.test(words[0]))) {
    return cleanCity(parts[parts.length - 2]);
  }
  // "Leeds LS1 4AB" or "Austin": the city is in this part.
  return cleanCity(words.join(" "));
}

function cleanCity(value: string | undefined): string | null {
  if (!value || /\d/.test(value) || value.length > 40) return null;
  return value.trim() || null;
}

/** Every {{placeholder}} a template can use. */
export function templateVars(lead: TemplateLead, settings: Pick<Settings, "sender">): Record<string, string> {
  const { sender } = settings;
  return {
    firstName: guessFirstName(lead.primaryEmail ?? lead.emails[0], lead.businessName) ?? "there",
    businessName: lead.businessName,
    demoUrl: lead.demoUrl ?? "",
    niche: lead.niche ?? "",
    city: parseCity(lead.address) ?? "",
    senderName: sender.name,
    senderCompany: sender.company,
    senderEmail: sender.email,
    senderWhatsapp: sender.whatsapp,
    senderWebsite: sender.website,
    senderPhone: sender.phone,
    unsubscribeUrl: unsubscribeUrl(lead.id),
  };
}

function render(template: { subject: string; body: string }, vars: Record<string, string>): RenderedMessage {
  return {
    subject: renderTemplate(template.subject, vars).replace(/\s+/g, " ").trim(),
    body: renderTemplate(template.body, vars).replace(/\n{3,}/g, "\n\n").trim(),
  };
}

/** The outreach email for a lead. */
export function renderEmail(lead: TemplateLead, settings: Pick<Settings, "sender" | "emailTemplate">): RenderedMessage {
  return render(settings.emailTemplate, templateVars(lead, settings));
}

/** The demo-view follow-up email; with `threadSubject` (the first email's) it replies in that thread. */
export function renderFollowUp(
  lead: TemplateLead,
  settings: Pick<Settings, "sender" | "followUpTemplate">,
  threadSubject?: string | null,
): RenderedMessage {
  const m = render(settings.followUpTemplate, templateVars(lead, settings));
  const t = threadSubject?.trim();
  return t ? { ...m, subject: /^re:/i.test(t) ? t : `Re: ${t}` } : m;
}

/** The contact-form message for a lead. */
export function renderFormMessage(lead: TemplateLead, settings: Pick<Settings, "sender" | "formTemplate">): RenderedMessage {
  return render(settings.formTemplate, templateVars(lead, settings));
}
