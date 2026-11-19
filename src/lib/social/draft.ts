import type { SocialLead } from "@/db/schema";
import { getSettings, renderTemplate, stripDashes, type Settings } from "@/lib/settings";
import type { JobOptions, JobResult, SocialChannel } from "@/lib/types";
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

/** What's wrong with an AI draft, or null if it can be used. */
export function checkSocialDraft(text: string, demoUrl: string, hasWebsite = false, maxChars = MAX_CHARS): string | null {
  if (!demoUrl || !text.includes(demoUrl)) return "demo link missing";
  if (hasWebsite && NO_SITE_CLAIM.test(text)) return "says they have no website, but they do";
  if (text.length > maxChars) return `too long (${text.length} chars)`;
  if (/\{\{|\[(?:your|name|handle|business)[^\]]*\]/i.test(text)) return "placeholder left in";
  if (/[—–]|\s-\s/.test(text)) return "dash in text";
  return null;
}

export async function aiDraft(lead: SocialLead, channel: SocialChannel, settings: Settings): Promise<string | null> {
  const vars = socialVars(lead, settings);
  const posts = sortedPosts(lead.posts).slice(0, 5);
  const site = ownWebsite(lead);
  const comment = isComment(lead, channel); // Facebook: a short public "great work on ..." comment on their latest post
  const text = await askText({
    task: "write_social",
    system: comment ? commentSystem(settings, site) : [
      `You write the personal middle of a first message from ${settings.sender.name} (${settings.sender.company}) to a small business on ${channel === "whatsapp" ? "WhatsApp" : "Instagram DM"}. Code adds the greeting, the link and the sign-off, so write only this middle part.`,
      site
        ? `They already have a website (${site}). ${settings.sender.name} built them a free, fresh redesign of it from their own posts and photos. Pitch it as a modern upgrade of their site. Never say or hint that they have no website, and never criticise their current one.`
        : `${settings.sender.name} already built them a free website from their own posts and photos (an online store if they sell products).`,
      `Tone: ${settings.ai.tone}. Always write in English, whatever language their posts or bio use.`,
      "One or two short sentences: mention one true, specific thing (a service or project from their posts, a product, people asking for quotes or prices in comments), then say what you built. Never invent facts.",
      "End with a colon, because the link follows on the next line. Do not write the link, a greeting, a sign-off, or anything about it being live or replying.",
      "Never use dashes (no em dash, no en dash, no spaced hyphen). Write like a person typing a quick message. Under 45 words, plain text, no hashtags, no emoji, no placeholders.",
      settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
      "Example: Saw your recent kitchen remodel in Austin, great work. I built a fresh, modern version of your site using your own photos and posts:",
    ]
      .filter(Boolean)
      .join("\n"),
    user: [
      `Seller: @${lead.handle}${lead.displayName ? ` (${lead.displayName})` : ""}`,
      lead.bio ? `Bio: ${lead.bio}` : "",
      `Their website: ${site ?? "none"}`,
      lead.ai?.products.length ? `Products: ${lead.ai.products.map((p) => `${p.name}${p.price ? ` ${p.price}` : ""}`).join("; ")}` : "",
      lead.pain?.examples.length ? `Buyer comments: ${lead.pain.examples.join(" | ")}` : "",
      ...posts.map((p) => `Post: ${(p.caption ?? "").slice(0, 150)}`),
    ]
      .filter(Boolean)
      .join("\n"),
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
const CLOSING = "It's already live, so have a look anytime. If you want to talk further, or need anything technical like a website or automation, just reply here.";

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
