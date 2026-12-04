import { z } from "zod";
import type { Lead } from "@/db/schema";
import { leadCode, renderPitch, type PitchVariant } from "@/lib/offer";
import { aiAvailable, askJson } from "@/providers/ai";
import { stripDashes, type Settings } from "@/lib/settings";
import { renderEmail, renderFormMessage, templateVars, type RenderedMessage } from "./templates";

export interface Draft extends RenderedMessage {
  generatedBy: "ai" | "template";
  /** Why the AI draft was rejected, when it fell back to the template. */
  fallbackReason?: string;
  /** Products mode: which A/B pitch it is. */
  variant?: PitchVariant;
}

export interface OutreachCopy {
  email: Draft;
  form: Draft;
}

const LIMITS = {
  email: { words: 90, chars: 900 },
  form: { words: 70, chars: 700 },
};

const messageSchema = z.object({ subject: z.string(), body: z.string() });
// email is left out while email is off (Settings → Limits): one draft, fewer tokens, fewer rejections.
const copySchema = z.object({ email: messageSchema.optional(), form: messageSchema });

type Vars = Record<string, string>;

/**
 * Write both the email and the form message for a lead in one AI call.
 * Each draft is checked; a draft that fails falls back to the settings
 * template, so outreach always has copy to send.
 */
export async function draftOutreach(lead: Lead, settings: Settings): Promise<OutreachCopy> {
  if (settings.offer.mode === "products") {
    const vars = templateVars(lead, settings);
    return {
      email: { ...renderPitch(settings.offer, lead.id, vars, "email", leadCode("website", lead.id)), generatedBy: "template" },
      form: { ...renderPitch(settings.offer, lead.id, vars, "form", leadCode("website", lead.id)), generatedBy: "template" },
    };
  }
  const templates: OutreachCopy = {
    email: { ...renderEmail(lead, settings), generatedBy: "template" },
    form: { ...renderFormMessage(lead, settings), generatedBy: "template" },
  };
  if (!settings.ai.personalizeMessages || !aiAvailable()) return templates;

  const vars = templateVars(lead, settings);
  vars.brief = leadBrief(lead, vars);
  const drafts = await askJson({
    task: "write_outreach",
    system: systemPrompt(settings),
    user: vars.brief,
    schema: copySchema,
    mock: () => mockCopy(lead, vars),
    maxTokens: settings.limits.useEmail ? 900 : 500,
    temperature: 0.6,
  });
  if (!drafts) return templates;

  return {
    email: drafts.email ? accept("email", drafts.email, vars, templates.email, (body) => `${body}\n\nDon't want to hear from me again? ${vars.unsubscribeUrl}`) : templates.email,
    form: accept("form", drafts.form, vars, templates.form),
  };
}

function accept(
  channel: keyof typeof LIMITS,
  draft: RenderedMessage,
  vars: Vars,
  fallback: Draft,
  finish: (body: string) => string = (b) => b,
): Draft {
  const subject = stripDashes(draft.subject).replace(/\s+/g, " ").trim();
  const body = tidyDraft(channel, stripDashes(draft.body), vars);
  const problem = checkDraft(channel, subject, body, vars);
  if (problem) {
    console.warn(`[ai] ${channel} draft rejected: ${problem} | ${JSON.stringify(body.slice(0, 160))}`);
    return { ...fallback, fallbackReason: problem };
  }
  return { subject, body: finish(body), generatedBy: "ai" };
}

const TEXT_OFFER = "If text or WhatsApp is easier, share your number and I'll message you there.";
const hasTextOffer = (body: string) => /\b(?:whatsapp|text)\b/i.test(body) && /\byour (?:phone |cell )?number\b/i.test(body);
// Dots only inside words, so "Hi E.C.O. Landscaping team," is a greeting but "Hi. I built" is not.
const GREETING = /^(?:hi|hey|hello|dear)\b(?:[^,.\n]|\.(?=\S)|(?<=\b\w)\.){0,60},/i;

/** Puts `line` in its own paragraph before the closing question; unchanged if there is no question after the opening. */
function beforeAsk(body: string, line: string): string {
  const paras = body.split("\n\n");
  let ask = paras.length - 1;
  while (ask > 0 && !paras[ask].includes("?")) ask--;
  if (ask <= 0) return body;
  paras.splice(ask, 0, line);
  return paras.join("\n\n");
}

/**
 * Cheap repairs for the rules models most often break, so a good draft isn't
 * thrown away: paragraph breaks, greeting on its own line, the closing
 * question on its own, the text/WhatsApp offer, the form's contact line and the sign-off.
 */
export function tidyDraft(channel: keyof typeof LIMITS, raw: string, vars: Vars): string {
  let body = raw.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!body.includes("\n")) body = body.split(vars.demoUrl).join(`\n\n${vars.demoUrl}\n\n`).replace(/[ \t]*\n[ \t]*/g, "\n").trim();
  // Some models separate lines with single newlines; treat each line as a paragraph.
  if (!body.includes("\n\n")) body = body.replace(/\n/g, "\n\n");
  body = body.replace(new RegExp(`(${GREETING.source})[ \\t]+(?=\\S)`, "i"), "$1\n\n");
  // Models often drop the greeting's comma ("Hi Oak team\n\n..." or "Hi there!"), which used to throw the whole draft away.
  body = body.replace(/^((?:hi|hey|hello|dear)\b[^,\n]{0,60}?)[ \t]*[!.]?(?=\n\n)/i, "$1,");
  // "TREE SERVICE" copied from their site reads as shouting (and fails the caps check): title-case it.
  body = body.replace(/\b[A-Z]{2,}(?:[ \t]+[A-Z]{2,})*\b/g, (run) =>
    /[A-Z]{5,}/.test(run.replace(/\b(?:HTTPS|HTML5?|HVAC)\b/g, ""))
      ? run.replace(/\b[A-Z]{4,}\b/g, (w) => (/^(?:HTTPS|HTML|HVAC)$/.test(w) ? w : w[0] + w.slice(1).toLowerCase()))
      : run,
  );
  body = body.replace(/([.!])[ \t]+([^.!?\n]+\?)/g, "$1\n\n$2").replace(/\n{3,}/g, "\n\n");
  if (!hasTextOffer(body)) body = beforeAsk(body, TEXT_OFFER);
  if (channel === "form" && vars.senderEmail && !body.includes(vars.senderEmail)) body = beforeAsk(body, `You can reach me at ${vars.senderEmail}.`);
  // "…your new site? Hassan" on one line: the name goes on its own line.
  if (vars.senderName) body = body.replace(new RegExp(`([?.!])[ \\t]+(${vars.senderName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})$`), "$1\n\n$2");
  if (vars.senderName && !body.split("\n\n").pop()!.includes(vars.senderName)) {
    // "Hassan\n\nReach me at x@y" is already signed: move the name to the end instead of signing twice.
    const paras = body.split("\n\n");
    const i = paras.findIndex((x, n) => n > 0 && x.trim() === vars.senderName);
    body = i > 0 ? [...paras.slice(0, i), ...paras.slice(i + 1), vars.senderName].join("\n\n") : `${body}\n\n${vars.senderName}`;
  }
  return body;
}

/** Numbers in `text` (outside links and emails), with "5.0" read as "5". */
function numbersIn(text: string): string[] {
  return (text.replace(/\S*(?:https?:\/\/|@)\S*/g, " ").match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));
}

/** Returns what's wrong with a draft, or null if it's fine to send. */
export function checkDraft(channel: keyof typeof LIMITS, subject: string, body: string, vars: Vars): string | null {
  const limit = LIMITS[channel];
  if (subject.length < 3 || subject.length > 90) return `subject length ${subject.length}`;
  if (!vars.demoUrl || !body.includes(vars.demoUrl)) return "demo URL missing";
  if ((body.match(/https?:\/\//g) ?? []).length > 1) return "more than one link";
  const whatsapp = (vars.senderWhatsapp ?? "").replace(/\D/g, "");
  if (whatsapp.length >= 7 && body.replace(/\D/g, "").includes(whatsapp)) return "sender WhatsApp number in text";
  if (channel === "form" && vars.senderEmail && !body.includes(vars.senderEmail)) return "sender email missing";
  if (!hasTextOffer(body)) return "text/WhatsApp offer missing";
  const sender = [vars.senderName, vars.senderCompany].filter(Boolean).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const toSender = sender && new RegExp(`^(?:hi|hey|hello|dear)\\s+(?:${sender})\\b|,\\s*(?:${sender})\\?`, "im");
  if (toSender && (toSender.test(body) || (vars.senderName && subject.toLowerCase().includes(vars.senderName.toLowerCase())))) return "addresses the sender";
  if (!body.includes("\n\n")) return "no paragraph breaks";
  const paras = body.split("\n\n");
  if (!GREETING.test(paras[0]) || paras[0].length > 70) return "greeting not on its own line";
  if (vars.senderName && !paras[paras.length - 1].includes(vars.senderName)) return "no sign-off";
  // Ratings, review counts and years must come from the lead data, not the model.
  if (vars.brief) {
    const known = new Set(numbersIn(vars.brief));
    const invented = numbersIn(`${subject}\n${body}`).find((n) => !known.has(n));
    if (invented) return `number not in lead data (${invented})`;
  }
  const text = `${subject}\n${body}`.split(vars.businessName || "\u0000").join("");
  if (/\bfree\b|no strings|guarantee|!!/i.test(text) || /\b[A-Z]{5,}\b/.test(text.replace(/\b(?:HTTPS|HTML5?|HVAC)\b/g, ""))) return "spammy wording";
  if (/\{\{|\[(?:your|name|first|company|business)[^\]]*\]|<[a-z][^>]*>/i.test(`${subject}\n${body}`)) return "placeholder left in text";
  if (/[—–]|\s-\s/.test(`${subject}\n${body}`)) return "dash in text";
  if (body.length > limit.chars) return `body too long (${body.length} chars)`;
  if (body.split(/\s+/).length > limit.words + 30) return "body too wordy";
  return null;
}

function systemPrompt(settings: Settings): string {
  const { sender, ai } = settings;
  return [
    `You write short cold outreach for ${sender.name} at ${sender.company}, a web studio.`,
    `${sender.name} has already built a redesigned version of the prospect's website from their business details, services and reviews. The only goal is to get them to look at the demo and reply.`,
    `Tone: ${ai.tone}.`,
    "Rules:",
    "- Always write in English, whatever language their website uses.",
    `- Write as the sender, first person. Open with a greeting by first name if one is given, otherwise "Hi <business> team" (never a town), followed by a comma. Within the first two sentences say who you are: ${sender.name} from ${sender.company}.`,
    "- Trades (HVAC, heating, plumbing, electrical, roofing): owners care about calls and booked jobs, not design. Say the new site puts their services and their phone number up front so a customer on a phone can reach them fast; if the brief lists emergency, 24/7 or same day service, say it is right at the top. Never use words like SEO, conversion, UX, modern or sleek.",
    "- Start the pitch with something specific to them, not with your name: a named service, their town or their reviews. Then say what the new site shows, with one concrete thing (their service list, their reviews up front, a quote button). Avoid stock phrases like \"redesigned version\", \"put together\", \"came across\" and \"I was looking at\".",
    "- Subject: sounds like a person wrote it for them, with their business name plus a service or town, like \"Oak Tree Care, stump removal page\". Never \"Redesigned website for <business>\".",
    "- Mention one or two specific, true things from the brief (a service they offer, their town, their reviews). Only name services that appear in the brief, using its wording. Never invent facts and never criticise their current site, except: if the brief gives a \"Site issue\", mention it once, gently and factually, as the reason you made the redesign. With no \"Site issue\" line, say nothing negative about their site; the homepage excerpt is cut short by us, not by their site.",
    "- Include the demo URL exactly as given, on its own line.",
    "- Never claim the demo uses their branding, logo or colours. Say it was built from their business details, services or reviews.",
    "- Do not include any phone or WhatsApp number. Both messages must include this sentence: \"If text or WhatsApp is easier, share your number and I'll message you there.\"",
    "- End with one short yes or no question, like whether they would like you to set it up as their new site, then sign off with just the name.",
    "- Include the business name in the subject. The demo URL is the only link.",
    "- Never use the words free, no strings attached or guarantee. No ALL CAPS words, no exclamation marks in a row. Do not offer other services.",
    settings.limits.useEmail && `- email: subject under 70 characters, body under ${LIMITS.email.words} words. Replying to the email is the main way to answer. Do not add an unsubscribe line; it is appended automatically.`,
    `- form: this goes into their website contact form, which has no reply thread, so say they can reach you at ${sender.email}, written exactly like that. Subject under 60 characters, body under ${LIMITS.form.words} words.`,
    "- Write numbers as digits, and only use numbers (rating, review count, years) exactly as the brief gives them. Write a business name given in ALL CAPS in normal capitalisation.",
    "- Plain text only. No markdown, no emoji, no placeholders like [Name]. Sound like one person who actually looked at their site.",
    "- Never use dashes: no em dash, no en dash, no spaced hyphen. Write like a person typing a quick message, with commas and full stops.",
    "- The demo is already live. Never ask if they would like to see it live; say it is up and they can look anytime.",
    "- Layout: the greeting alone on the first line (addressed to them, never to the sender), then blank lines between the pitch, the link, the contact line and the question, and the sender's name alone on the last line.",
    ai.extraInstructions ? `Also: ${ai.extraInstructions}` : "",
    settings.limits.useEmail
      ? 'Return {"email": {"subject": string, "body": string}, "form": {"subject": string, "body": string}}.'
      : 'Write only the form message. Return {"form": {"subject": string, "body": string}}.',
  ]
    .filter(Boolean)
    .join("\n");
}

function leadBrief(lead: Lead, vars: Vars): string {
  const b = lead.branding;
  const lines = [
    `Business: ${lead.businessName}`,
    vars.firstName !== "there" ? `Possible first name (guessed from their email, may be a surname or username; greet the team instead unless it is a common English or Spanish first name): ${vars.firstName}` : "First name: unknown",
    lead.niche ? `Industry: ${lead.niche}` : "",
    vars.city ? `Town: ${vars.city}` : "",
    `Current website: ${lead.websiteUrl}`,
    lead.rating ? `Google rating: ${lead.rating} from ${lead.reviewCount ?? "some"} reviews` : "",
    b?.tagline ? `Their tagline: ${b.tagline}` : "",
    b?.description ? `Their description: ${b.description.slice(0, 300)}` : "",
    b?.services?.length ? `Services: ${b.services.slice(0, 6).join(", ")}` : "",
    b?.textSample ? `Homepage excerpt: ${b.textSample.slice(0, 400)}` : "",
    lead.siteAudit?.issues[0] ? `Site issue: ${lead.siteAudit.issues[0].text}` : "",
    `Demo URL: ${vars.demoUrl}`,
  ];
  return lines.filter(Boolean).join("\n");
}

/** Stand-in for the model: a lightly personalised version of the default pitch. */
function mockCopy(lead: Lead, vars: Vars): z.infer<typeof copySchema> {
  const greeting = vars.firstName !== "there" ? `Hey ${vars.firstName},` : `Hi ${lead.businessName} team,`;
  const service = lead.branding?.services?.[0]?.toLowerCase();
  const hook = [
    service ? `your ${service} work` : `${lead.businessName}`,
    vars.city ? `in ${vars.city}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const text = "If text or WhatsApp is easier, share your number and I'll message you there.";
  const ask = "Would you like me to set it up as your new site?";
  return {
    email: {
      subject: `A new website for ${lead.businessName}`,
      body: `${greeting}\n\n${vars.senderName} here from ${vars.senderCompany}. I came across ${hook} and built a redesigned version of your website from your services and reviews.\n\n${vars.demoUrl}\n\nIt's live and works on phones. ${text}\n\n${ask}\n\n${vars.senderName}`,
    },
    form: {
      subject: `Website redesign for ${lead.businessName}`,
      body: `Hi, ${vars.senderName} from ${vars.senderCompany} here. I came across ${hook} and built a redesigned version of your website from your services and reviews:\n\n${vars.demoUrl}\n\nYou can reach me at ${vars.senderEmail}. ${text}\n\n${ask}\n\nThanks,\n${vars.senderName}`,
    },
  };
}
