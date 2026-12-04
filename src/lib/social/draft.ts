import type { SocialLead } from "@/db/schema";
import { getSettings, renderTemplate, stripDashes, type Settings } from "@/lib/settings";
import type { JobOptions, JobResult, SocialChannel } from "@/lib/types";
import { leadCode, renderPitch, tagLinks } from "@/lib/offer";
import { aiAvailable, askText } from "@/providers/ai";
import { claimSocial, recordSocialFailure, transitionSocial } from "./leads";
import { channelTarget } from "./links";
import { chooseChannel, linkTypeOf, sortedPosts } from "./signals";

/** social-draft: pick the channel and write the message the intern will send. */

const MAX_CHARS = 700;
/** A Facebook comment stays short: ~40 words. */
const MAX_COMMENT_CHARS = 280;

export function socialVars(lead: SocialLead, settings: Pick<Settings, "sender">): Record<string, string> {
  const { sender } = settings;
  return {
    handle: `@${lead.handle}`,
    name: lead.displayName || lead.handle,
    // Full URL: chat apps only make a link clickable with the scheme.
    demoUrl: lead.demoUrl ?? "",
    niche: lead.ai?.niche || lead.category?.toLowerCase() || "products",
    senderName: sender.name,
    senderCompany: sender.company,
    senderWhatsapp: sender.whatsapp,
    senderEmail: sender.email,
  };
}

export function templateFor(channel: SocialChannel, kind: "initial" | "follow_up", settings: Pick<Settings, "socialTemplates">): string {
  const t = settings.socialTemplates;
  if (kind === "follow_up") return t.followUp;
  // Messenger is only ever a Facebook lead, which is contacted by commenting on their latest post.
  return channel === "email" ? t.email : channel === "messenger" ? t.facebookComment : t[channel];
}

/** Facebook leads always get the short public comment, whatever app it's sent on (email aside). */
export const isComment = (lead: Pick<SocialLead, "platform">, channel: SocialChannel) => channel === "messenger" || (lead.platform === "facebook" && channel !== "email");

export function renderSocial(lead: SocialLead, channel: SocialChannel, kind: "initial" | "follow_up", settings: Settings) {
  const vars = socialVars(lead, settings);
  if (settings.offer.mode === "products") {
    const pitch = renderPitch(settings.offer, lead.id, { ...vars, firstName: "there", niche: lead.ai?.niche || lead.category || "" }, "chat", leadCode("social", lead.id));
    // Products: only a real Facebook comment (messenger) is the short comment; WhatsApp to a Facebook lead gets the full pitch.
    const body = kind === "follow_up" ? settings.offer.followUp : channel === "messenger" ? settings.offer.comment : null;
    return { body: body ? tagLinks(renderTemplate(body, { ...vars, hook: GENERIC_HOOK }).trim(), leadCode("social", lead.id)) : pitch.body, subject: renderTemplate(settings.offer.subject, { ...vars, businessName: vars.name }) };
  }
  return {
    body: renderTemplate(templateFor(kind === "initial" && isComment(lead, channel) ? "messenger" : channel, kind, settings), vars).trim(),
    subject: renderTemplate(settings.socialTemplates.emailSubject, vars),
  };
}

/** Chat apps show Markdown literally: "[x](url)" -> "url", drop **bold** / _italics_ / headings and wrapping quotes. */
export function plainText(text: string): string {
  return stripDashes(text)
    .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => (label && !url.includes(label.replace(/^https?:\/\//, "")) ? `${label} ${url}` : url))
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^["']|["']$/g, "")
    .trim();
}

/** Their own website from the bio links, if they have one (we still pitch them: a redesign). */
export function ownWebsite(lead: Pick<SocialLead, "externalUrls">): string | null {
  return lead.externalUrls.find((u) => linkTypeOf(u) === "website") ?? null;
}

const NO_SITE_CLAIM = /\b(?:don'?t|do not|doesn'?t|does not)\s+(?:yet\s+)?have\s+(?:a|any)\s+website|\bno\s+website\b|\bwithout\s+a\s+website\b|\bwebsite\s+yet\b/i;

/**
 * Products-mode AI opener that must not go out: a refusal ("I'm sorry, but I can't help with that" went out as a
 * comment once), an @handle, long numbers ("the 6267 tiles" reads like a scraper), dashes or template leftovers.
 */
export const badHook = (h: string) =>
  h.length > 160 || /[—–]|\s-\s|\{\{|\[|\d{3,}|@\w/.test(h) || /\b(sorry|apologi[sz]e|can['’]?t|cannot|unable to|as an ai|i don['’]?t)\b/i.test(h);

/** What's wrong with an AI draft, or null if it can be used. */
export function checkSocialDraft(text: string, demoUrl: string, hasWebsite = false, maxChars = MAX_CHARS): string | null {
  if (!demoUrl || !text.includes(demoUrl)) return "demo link missing";
  if (hasWebsite && NO_SITE_CLAIM.test(text)) return "says they have no website, but they do";
  if (text.length > maxChars) return `too long (${text.length} chars)`;
  if (/\{\{|\[(?:your|name|handle|business)[^\]]*\]/i.test(text)) return "placeholder left in";
  if (/[—–]|\s-\s/.test(text)) return "dash in text";
  return null;
}

/** Products-mode Facebook comment opener when there's no AI line. */
const GENERIC_HOOK = "Great work on your recent jobs!";

/** What the AI knows about the account: profile, website and recent post captions. */
function leadContext(lead: SocialLead, site: string | null): string {
  return [
    `Seller: @${lead.handle}${lead.displayName ? ` (${lead.displayName})` : ""}`,
    lead.bio ? `Bio: ${lead.bio}` : "",
    `Their website: ${site ?? "none"}`,
    lead.ai?.products.length ? `Products: ${lead.ai.products.map((p) => `${p.name}${p.price ? ` ${p.price}` : ""}`).join("; ")}` : "",
    lead.pain?.examples.length ? `Buyer comments: ${lead.pain.examples.join(" | ")}` : "",
    ...sortedPosts(lead.posts).slice(0, 5).map((p) => `Post: ${(p.caption ?? "").slice(0, 150)}`),
  ]
    .filter(Boolean)
    .join("\n");
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Products-mode DM: "Hey!", the AI's personal line, then the fixed A/B pitch without its own greeting. */
export function composeProductDm(hook: string, pitch: string): string {
  return `Hey!\n\n${cap(hook)}\n\n${cap(pitch.replace(/^(?:hi|hey|hello)\b[^,\n]{0,40},\s*/i, ""))}`;
}

/**
 * Products mode: the pitch stays the fixed A/B copy and only the opening line is the AI's, so no two DMs are identical
 * (identical DMs get flagged as spam). Facebook: the AI's "great work on ..." line opens the comment template.
 */
async function productDraft(lead: SocialLead, channel: SocialChannel, settings: Settings): Promise<string | null> {
  const site = ownWebsite(lead);
  const comment = channel === "messenger";
  const text = await askText({
    task: "write_social",
    system: comment ? commentSystem(settings, site) : [
      `You write the first line of a ${channel === "whatsapp" ? "WhatsApp message" : "Instagram DM"} from ${settings.sender.name} to a small service business. Code adds the greeting and the rest of the message, so write only this one line.`,
      "One sentence reacting to one true, specific thing from their recent posts or bio (a job, a project, a town, a service), like a person who just scrolled their feed. Never invent facts.",
      `Tone: ${settings.ai.tone}. Always write in English, whatever language their posts use.`,
      "No pitch, no mention of tools, websites or software, no question, no greeting, no link, no sign-off. No dashes, hashtags, emoji or placeholders. Under 20 words, ends with a full stop. Avoid exact counts and prices; describe the work instead.",
      settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
      "Example: Saw the rooftop unit swap you posted in Plano, really clean install.",
    ]
      .filter(Boolean)
      .join("\n"),
    user: leadContext(lead, site),
    mock: () => null,
    maxTokens: 120,
    temperature: 0.7,
  });
  const hook = text ? hookOf(text, ".")?.replace(/‑/g, "-") : null;
  if (!hook || badHook(hook) || (site && NO_SITE_CLAIM.test(hook))) return null;
  if (comment) return tagLinks(renderTemplate(settings.offer.comment, { ...socialVars(lead, settings), hook: cap(hook) }).trim(), leadCode("social", lead.id));
  return composeProductDm(hook, renderSocial(lead, channel, "initial", settings).body);
}

export async function aiDraft(lead: SocialLead, channel: SocialChannel, settings: Settings): Promise<string | null> {
  if (settings.offer.mode === "products") return productDraft(lead, channel, settings);
  const vars = socialVars(lead, settings);
  const site = ownWebsite(lead);
  const comment = isComment(lead, channel); // Facebook: a short public "great work on ..." comment on their latest post
  const text = await askText({
    task: "write_social",
    system: comment ? commentSystem(settings, site) : [
      `You write the personal middle of a first message from ${settings.sender.name} (${settings.sender.company}) to a small business on ${channel === "whatsapp" ? "WhatsApp" : "Instagram DM"}. Code adds the greeting, the link and the sign-off, so write only this middle part.`,
      site
        ? `They already have a website (${site}). ${settings.sender.name} built them a free, fresh redesign of it from their own posts and photos. Pitch it as a modern upgrade of their site. Never say or hint that they have no website, and never criticise their current one.`
        : `${settings.sender.name} already built them a free website from their own posts and photos, showing their services and work.`,
      `Tone: ${settings.ai.tone}. Always write in English, whatever language their posts or bio use.`,
      "One or two short sentences: mention one true, specific thing (a service or project from their posts, or people asking for quotes in comments), then say what you built. Never mention a store, products, prices or ordering. Never invent facts.",
      "End with a colon, because the link follows on the next line. Do not write the link, a greeting, a sign-off, or anything about it being live or replying.",
      "Never use dashes (no em dash, no en dash, no spaced hyphen). Write like a person typing a quick message. Under 45 words, plain text, no hashtags, no emoji, no placeholders.",
      settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
      "Example: Saw your recent kitchen remodel in Austin, great work. I built a fresh, modern version of your site using your own photos and posts:",
    ]
      .filter(Boolean)
      .join("\n"),
    user: leadContext(lead, site),
    mock: () => null,
    maxTokens: 250,
    temperature: 0.6,
  });
  const hook = text ? hookOf(text, comment ? "." : ":") : null;
  if (!hook) return null;
  const message = comment ? composeComment(hook, vars) : composeDraft(hook, vars, settings);
  return checkSocialDraft(message, vars.demoUrl, !!site, comment ? MAX_COMMENT_CHARS : MAX_CHARS) ? null : message;
}

/** Fixed part of every DM: reply offer. The demo is already live, so never ask to "see it live". */
const CLOSING = "It's already live, so have a look anytime. Want me to set it up as your website?";

/** Greeting, the personal line, the link on its own line, the closing and the sign-off, each separated by a blank line. */
export function composeDraft(hook: string, vars: Record<string, string>, settings: Pick<Settings, "sender">): string {
  return `Hey!\n\n${hook}\n${vars.demoUrl}\n\n${CLOSING}\n\n${settings.sender.name}, ${settings.sender.company}`;
}

/** Facebook: one public comment on their latest post. No greeting, sign-off, phone or pricing; ends on a light question. */
export function composeComment(hook: string, vars: Record<string, string>): string {
  return `${hook.charAt(0).toUpperCase()}${hook.slice(1)} I made you a free demo website from your posts: ${vars.demoUrl} Want me to send over the details?`;
}

function commentSystem(settings: Settings, site: string | null): string {
  return [
    `You write one short sentence for ${settings.sender.name} (${settings.sender.company}) to post as a public comment on a small business's latest Facebook post. Code adds the demo link and a short question after it.`,
    "The sentence must start with 'great work on' and name one true, specific project or thing from their posts, like a person reacting to that post, for example: great work on the Memphis sprinkler install.",
    site ? "Never say or hint that they have no website, and never criticise their current one." : "",
    `Tone: ${settings.ai.tone}. Always write in English, whatever language their posts use. Never invent facts.`,
    "Under 20 words, lowercase start, ends with a full stop. Friendly and public appropriate: no sales pitch, prices, phone numbers or ALL CAPS. No link, greeting, sign-off, dashes, hashtags, emoji or placeholders.",
    settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The AI's middle line, tidied: no greeting or link, one line, ends with `end` (a colon before a link). Null if nothing usable. */
export function hookOf(text: string, end = ":"): string | null {
  const hook = plainText(text)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^(?:hey|hi|hello)(?:\s+there)?\s*[!.,]\s*/i, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/[\s.,;:!?]+$/, "")
    .trim();
  return hook.length >= 20 && hook.length <= 320 ? `${hook}${end}` : null;
}

export async function runSocialDraftJob(opts: JobOptions = {}): Promise<JobResult> {
  const settings = await getSettings();
  const batch = await claimSocial("demo_ready", opts.limit ?? settings.social.draftBatch, opts.leadId);
  if (batch.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No demos waiting for a draft" };
  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };

  for (const lead of batch) {
    result.processed++;
    try {
      let channel = chooseChannel(lead);
      if (!channelTarget(channel, lead)) channel = lead.businessEmail ? "email" : "instagram";
      const template = renderSocial(lead, channel, "initial", settings);
      const ai = settings.ai.personalizeMessages && aiAvailable() && channel !== "email" ? await aiDraft(lead, channel, settings) : null;
      await transitionSocial(lead, "ready", {
        message: `Draft ready for ${channel} (${ai ? "AI" : "template"})`,
        patch: { channel, draft: ai ?? template.body, draftBy: ai ? "ai" : "template" },
      });
      result.succeeded++;
    } catch (err) {
      result.failed++;
      await recordSocialFailure(lead, err);
    }
  }
  return result;
}
