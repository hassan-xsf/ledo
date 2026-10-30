import type { SocialLead } from "@/db/schema";
import { getSettings, renderTemplate, type Settings } from "@/lib/settings";
import type { JobOptions, JobResult, SocialChannel } from "@/lib/types";
import { aiAvailable, askText } from "@/providers/ai";
import { claimSocial, recordSocialFailure, transitionSocial } from "./leads";
import { channelTarget } from "./links";
import { chooseChannel, sortedPosts } from "./signals";

/** social-draft: pick the channel and write the message the intern will send. */

const MAX_CHARS = 700;

export function socialVars(lead: SocialLead, settings: Pick<Settings, "sender">): Record<string, string> {
  const { sender } = settings;
  return {
    handle: `@${lead.handle}`,
    name: lead.displayName || lead.handle,
    demoUrl: lead.demoUrl?.replace(/^https?:\/\//, "") ?? "",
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
  return text
    .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => (label && !url.includes(label.replace(/^https?:\/\//, "")) ? `${label} ${url}` : url))
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^["']|["']$/g, "")
    .trim();
}

/** What's wrong with an AI draft, or null if it can be used. */
export function checkSocialDraft(text: string, demoUrl: string): string | null {
  if (!demoUrl || !text.includes(demoUrl)) return "demo link missing";
  if (text.length > MAX_CHARS) return `too long (${text.length} chars)`;
  if (/\{\{|\[(?:your|name|handle|business)[^\]]*\]/i.test(text)) return "placeholder left in";
  return null;
}

async function aiDraft(lead: SocialLead, channel: SocialChannel, template: string, settings: Settings): Promise<string | null> {
  const vars = socialVars(lead, settings);
  const posts = sortedPosts(lead.posts).slice(0, 5);
  const text = await askText({
    task: "write_social",
    system: [
      `You write one short first message from ${settings.sender.name} (${settings.sender.company}) to a small seller on ${channel === "whatsapp" ? "WhatsApp" : channel === "messenger" ? "Facebook Messenger" : "Instagram DM"}.`,
      `${settings.sender.name} already built them a free online store from their own posts. The goal is a reply.`,
      `Tone: ${settings.ai.tone}. Match the seller's language if it is clearly not English (Roman Urdu is fine).`,
      "Mention one true, specific thing (a product, buyers asking prices in comments). Never invent facts.",
      `Include this link exactly once: ${vars.demoUrl}`,
      `Under 70 words. Plain text, no hashtags, no emoji spam, no placeholders. Sign off as "${settings.sender.name}, ${settings.sender.company}".`,
      settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
      `Style example:\n${renderTemplate(template, vars)}`,
    ]
      .filter(Boolean)
      .join("\n"),
    user: [
      `Seller: @${lead.handle}${lead.displayName ? ` (${lead.displayName})` : ""}`,
      lead.bio ? `Bio: ${lead.bio}` : "",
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
  return clean && !checkSocialDraft(clean, vars.demoUrl) ? clean : null;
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
