import { z } from "zod";
import type { Lead } from "@/db/schema";
import { aiAvailable, askJson } from "@/providers/ai";
import { stripDashes, type Settings } from "@/lib/settings";
import { renderEmail, renderFormMessage, templateVars, type RenderedMessage } from "./templates";

export interface Draft extends RenderedMessage {
  generatedBy: "ai" | "template";
  /** Why the AI draft was rejected, when it fell back to the template. */
  fallbackReason?: string;
}

export interface OutreachCopy {
  email: Draft;
  form: Draft;
}

const LIMITS = {
  email: { words: 170, chars: 1600 },
  form: { words: 110, chars: 1000 },
};

const messageSchema = z.object({ subject: z.string(), body: z.string() });
const copySchema = z.object({ email: messageSchema, form: messageSchema });

type Vars = Record<string, string>;

/**
 * Write both the email and the form message for a lead in one AI call.
 * Each draft is checked; a draft that fails falls back to the settings
 * template, so outreach always has copy to send.
 */
export async function draftOutreach(lead: Lead, settings: Settings): Promise<OutreachCopy> {
  const templates: OutreachCopy = {
    email: { ...renderEmail(lead, settings), generatedBy: "template" },
    form: { ...renderFormMessage(lead, settings), generatedBy: "template" },
  };
  if (!settings.ai.personalizeMessages || !aiAvailable()) return templates;

  const vars = templateVars(lead, settings);
  const drafts = await askJson({
    task: "write_outreach",
    system: systemPrompt(settings),
    user: leadBrief(lead, vars),
    schema: copySchema,
    mock: () => mockCopy(lead, vars),
    maxTokens: 900,
    temperature: 0.6,
  });
  if (!drafts) return templates;

  return {
    email: accept("email", drafts.email, vars, templates.email, (body) => `${body}\n\nDon't want to hear from me again? ${vars.unsubscribeUrl}`),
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
  const body = stripDashes(draft.body).replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const problem = checkDraft(channel, subject, body, vars);
  if (problem) {
    console.warn(`[ai] ${channel} draft rejected: ${problem}`);
    return { ...fallback, fallbackReason: problem };
  }
  return { subject, body: finish(body), generatedBy: "ai" };
}

/** Returns what's wrong with a draft, or null if it's fine to send. */
export function checkDraft(channel: keyof typeof LIMITS, subject: string, body: string, vars: Vars): string | null {
  const limit = LIMITS[channel];
  if (subject.length < 3 || subject.length > 90) return `subject length ${subject.length}`;
  if (!vars.demoUrl || !body.includes(vars.demoUrl)) return "demo URL missing";
  const contacts = [vars.senderWhatsapp, vars.senderEmail].filter(Boolean);
  if (!contacts.some((c) => body.includes(c))) return "sender contact details missing";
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
    `${sender.name} has already built a free redesign of the prospect's website using their own branding. The only goal is to get them to look at the demo and reply.`,
    `Tone: ${ai.tone}.`,
    "Rules:",
    "- Always write in English, whatever language their website uses.",
    "- Write as the sender, first person. Open with a greeting by first name if one is given, otherwise \"Hi there\" or \"Hi <business> team\".",
    "- Mention one or two specific, true things from the brief (a service they offer, their town, their reviews). Never invent facts and never criticise their current site.",
    "- Include the demo URL exactly as given, on its own line.",
    `- End with how to reach ${sender.name}: WhatsApp ${sender.whatsapp} or email ${sender.email}, written exactly like that, then sign off as ${sender.name}.`,
    `- email: subject under 70 characters, body under ${LIMITS.email.words} words. Do not add an unsubscribe line; it is appended automatically.`,
    `- form: this goes into their website contact form. Subject under 60 characters, body under ${LIMITS.form.words} words, no sign-off block beyond the name.`,
    "- Plain text only. No markdown, no emoji, no placeholders like [Name].",
    "- Never use dashes: no em dash, no en dash, no spaced hyphen. Write like a person typing a quick message, with commas and full stops.",
    "- The demo is already live. Never ask if they would like to see it live; say it is up and they can look anytime.",
    "- Separate the greeting, the pitch, the link and the contact line with blank lines.",
    `- Before the sign-off, say that if they want to talk further, or need anything technical like a website, automation or similar, they can just reply.`,
    ai.extraInstructions ? `Also: ${ai.extraInstructions}` : "",
    'Return {"email": {"subject": string, "body": string}, "form": {"subject": string, "body": string}}.',
  ]
    .filter(Boolean)
    .join("\n");
}

function leadBrief(lead: Lead, vars: Vars): string {
  const b = lead.branding;
  const lines = [
    `Business: ${lead.businessName}`,
    vars.firstName !== "there" ? `First name: ${vars.firstName}` : "First name: unknown",
    lead.niche ? `Industry: ${lead.niche}` : "",
    vars.city ? `Town: ${vars.city}` : "",
    `Current website: ${lead.websiteUrl}`,
    lead.rating ? `Google rating: ${lead.rating} from ${lead.reviewCount ?? "some"} reviews` : "",
    b?.tagline ? `Their tagline: ${b.tagline}` : "",
    b?.description ? `Their description: ${b.description.slice(0, 300)}` : "",
    b?.services?.length ? `Services: ${b.services.slice(0, 6).join(", ")}` : "",
    b?.textSample ? `Homepage excerpt: ${b.textSample.slice(0, 400)}` : "",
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
  const contact = `If you like it, WhatsApp me on ${vars.senderWhatsapp} or email ${vars.senderEmail}.`;
  return {
    email: {
      subject: `A new website for ${lead.businessName}`,
      body: `${greeting}\n\n${vars.senderName} here from ${vars.senderCompany}. I came across ${hook} and built a redesigned version of your website using your own branding.\n\n${vars.demoUrl}\n\nIt's live and works on mobile, and there's no cost to look.\n\n${contact}\n\n${vars.senderName}`,
    },
    form: {
      subject: `Website redesign for ${lead.businessName}`,
      body: `Hi, ${vars.senderName} from ${vars.senderCompany} here. I came across ${hook} and built a free redesign of your website with your branding:\n\n${vars.demoUrl}\n\n${contact}\n\nThanks,\n${vars.senderName}`,
    },
  };
}
