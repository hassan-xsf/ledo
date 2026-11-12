import type { SocialLead } from "@/db/schema";
import { getSettings, renderTemplate, stripDashes, type Settings } from "@/lib/settings";
import type { JobOptions, JobResult, SocialChannel } from "@/lib/types";
import { aiAvailable, askText } from "@/providers/ai";
import { claimSocial, recordSocialFailure, transitionSocial } from "./leads";
import { channelTarget } from "./links";
import { chooseChannel, linkTypeOf, sortedPosts } from "./signals";

/** social-draft: pick the channel and write the message the intern will send. */

const MAX_CHARS = 700;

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
  return channel === "email" ? t.email : t[channel];
}

export function renderSocial(lead: SocialLead, channel: SocialChannel, kind: "initial" | "follow_up", settings: Settings) {
  const vars = socialVars(lead, settings);
  return {
    body: renderTemplate(templateFor(channel, kind, settings), vars).trim(),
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
export function checkSocialDraft(text: string, demoUrl: string, hasWebsite = false): string | null {
  if (!demoUrl || !text.includes(demoUrl)) return "demo link missing";
  if (hasWebsite && NO_SITE_CLAIM.test(text)) return "says they have no website, but they do";
  if (text.length > MAX_CHARS) return `too long (${text.length} chars)`;
  if (/\{\{|\[(?:your|name|handle|business)[^\]]*\]/i.test(text)) return "placeholder left in";
  if (/[—–]|\s-\s/.test(text)) return "dash in text";
  return null;
}

export async function aiDraft(lead: SocialLead, channel: SocialChannel, template: string, settings: Settings): Promise<string | null> {
  const vars = socialVars(lead, settings);
  const posts = sortedPosts(lead.posts).slice(0, 5);
  const site = ownWebsite(lead);
  const text = await askText({
    task: "write_social",
    system: [
      `You write one short first message from ${settings.sender.name} (${settings.sender.company}) to a small business on ${channel === "whatsapp" ? "WhatsApp" : channel === "messenger" ? "Facebook Messenger" : "Instagram DM"}.`,
      site
        ? `They already have a website (${site}). ${settings.sender.name} built them a free, fresh redesign of it from their own posts and photos. Pitch it as a modern upgrade of their site. Never say or hint that they have no website, and never criticise their current one. The goal is a reply.`
        : `${settings.sender.name} already built them a free website from their own posts and photos (an online store if they sell products). The goal is a reply.`,
      `Tone: ${settings.ai.tone}. Always write in English, whatever language their posts or bio use. Keep the sign-off exactly as given, never translated.`,
      "Mention one true, specific thing (a service or project from their posts, a product, people asking for quotes or prices in comments). Never invent facts.",
      `Include this link exactly once: ${vars.demoUrl}`,
      `Never use dashes (no em dash, no en dash, no spaced hyphen). Write like a person typing a quick message.`,
      "The demo is already live. Never ask if they would like to see it live or go live; just tell them it is up and they can look whenever.",
      "Layout, with a blank line between each part:",
      "1. A short greeting on its own line (Hey! or Hi!).",
      "2. One or two sentences naming something specific and true from their posts, then what you built, ending with a colon. The link goes on the next line by itself, with no full stop after it.",
      "3. One sentence saying it is already live and they can look through it anytime.",
      "4. One sentence: if they want to talk further, or need anything technical like a website, automation or similar, they can just reply here.",
      `5. The sign-off on its own line.`,
      `Under 80 words. Plain text, no hashtags, no emoji spam, no placeholders. Sign off as "${settings.sender.name}, ${settings.sender.company}".`,
      settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
      `Style example:\n${renderTemplate(template, vars)}`,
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
  const clean = text ? plainText(text) : null;
  return clean && !checkSocialDraft(clean, vars.demoUrl, !!site) ? clean : null;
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
      const ai = settings.ai.personalizeMessages && aiAvailable() && channel !== "email" ? await aiDraft(lead, channel, templateFor(channel, "initial", settings), settings) : null;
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
