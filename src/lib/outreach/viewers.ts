import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { leadEvents, leads, type Lead, type SocialLead } from "@/db/schema";
import { deviceOf, placeOf, viewSkip, type DemoView } from "@/lib/builder/views";
import { stripDashes, type Settings } from "@/lib/settings";
import type { SocialChannel } from "@/lib/types";
import { aiAvailable, askText } from "@/providers/ai";
import { guessFirstName, parseCity } from "./templates";

/**
 * Warm leads: contacted businesses that really opened their demo (viewSkip drops scanners and us). The extension's
 * Viewed tab lists them with what we know and a curated follow-up for WhatsApp / Instagram / Messenger.
 * Website leads are done once a person sends that follow-up (a "viewer_follow_up" event); social leads use viewFollowUp.
 */

export interface ViewerInfo {
  views: number;
  firstAt: string;
  lastAt: string;
  device: string;
  place: string;
  /** How our first message went: "contact form", "email", "Instagram DM"... */
  via: string;
  contactedAt: string | null;
  /** Digits, country code first. */
  whatsapp: string | null;
  instagram: string | null;
  facebook: string | null;
  /** One-line facts for the person sending, best move first. */
  signals: string[];
}

export const VIEWER_DONE = "viewer_follow_up";
const LOOKBACK_DAYS = 30;

/** "(512) 555-0134" -> "15125550134". US numbers come without the 1; anything too short isn't a WhatsApp number. */
export function waNumber(phone: string | null | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length === 10) return `1${d}`;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

const ago = (at: Date, now: number) => {
  const h = (now - at.getTime()) / 3_600_000;
  return h < 1 ? "under an hour ago" : h < 24 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} day${h < 36 ? "" : "s"} ago`;
};

/** "earlier today", "yesterday", "on Tuesday", "on Nov 12": how the follow-up refers to our first message. */
export function whenSent(at: Date | null, now = Date.now()): string {
  if (!at) return "recently";
  // Calendar days in US Central time, where the leads are.
  const day = (t: number) => Date.parse(new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Chicago" }));
  const days = Math.round((day(now) - day(at.getTime())) / 86_400_000);
  if (days <= 0) return "earlier today";
  if (days === 1) return "yesterday";
  if (days < 6) return `on ${at.toLocaleDateString("en-US", { weekday: "long", timeZone: "America/Chicago" })}`;
  return `on ${at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" })}`;
}

const VIA: Record<string, string> = { form: "contact form", email: "email" };

interface ViewRow {
  at: Date;
  data: DemoView;
}

/** The facts and the best move, from the real views (newest first) and how we reach them. */
export function viewerSignals(views: ViewRow[], reach: Pick<ViewerInfo, "whatsapp" | "instagram" | "facebook" | "via">, now = Date.now()): string[] {
  const last = views[0], first = views[views.length - 1];
  const out: string[] = [];
  const alt = reach.instagram ? " Not on WhatsApp? Use their Instagram." : reach.facebook ? " Not on WhatsApp? Use their Facebook page." : "";
  if (reach.whatsapp) out.push(`Best move: WhatsApp their business number. They never answered the first message, so a new app gets seen.${alt}`);
  else if (reach.instagram) out.push("Best move: DM their Instagram. A new app gets seen where the first message didn't.");
  else if (reach.facebook) out.push("Best move: message their Facebook page.");
  const days = new Set(views.map((v) => v.at.toISOString().slice(0, 10))).size;
  out.push(
    views.length > 1
      ? `Opened it ${views.length} times${days > 1 ? ` over ${days} days` : ""}, last ${ago(last.at, now)}: they're weighing it.`
      : `Opened it once, ${ago(last.at, now)}.`,
  );
  if (now - last.at.getTime() < 24 * 3_600_000) out.push("Still fresh: send it now.");
  if (/iPhone|Android/.test(deviceOf(String(last.data.userAgent ?? "")))) out.push("On a phone: keep it short.");
  if (first !== last && last.at.getTime() - first.at.getTime() > 12 * 3_600_000) out.push("Came back on another day: real interest, ask what they'd change.");
  out.push(`First message: ${reach.via}. Never say you saw them open it.`);
  return out;
}

/**
 * Viewer info for contacted website leads not yet followed up by a person, newest view first.
 * `leadIds` limits it to those leads (the card of one lead); without it, the Viewed tab's list.
 */
export async function websiteViewers(leadIds?: number[], now = Date.now()): Promise<{ lead: Lead; info: ViewerInfo }[]> {
  if (leadIds && leadIds.length === 0) return [];
  const rows = await db
    .select({ lead: leads, at: leadEvents.createdAt, data: leadEvents.data })
    .from(leadEvents)
    .innerJoin(leads, eq(leads.id, leadEvents.leadId))
    .where(
      and(
        eq(leadEvents.type, "demo_viewed"),
        eq(leads.status, "contacted"),
        gt(leadEvents.createdAt, sql`greatest(${leads.contactedAt}, now() - make_interval(days => ${LOOKBACK_DAYS}))`),
        sql`coalesce(${leadEvents.data}->>'likelyBot', 'false') <> 'true'`,
        sql`not exists (select 1 from ${leadEvents} d where d.lead_id = ${leads.id} and d.type = ${VIEWER_DONE})`,
        leadIds ? inArray(leads.id, leadIds) : undefined,
      ),
    )
    .orderBy(desc(leadEvents.createdAt))
    .limit(2000);

  const byLead = new Map<number, { lead: Lead; views: ViewRow[] }>();
  for (const r of rows) {
    const data = (r.data ?? {}) as DemoView;
    if (viewSkip(data, r.lead.contactedAt, r.at.getTime())) continue;
    const entry = byLead.get(r.lead.id) ?? { lead: r.lead, views: [] };
    entry.views.push({ at: r.at, data });
    byLead.set(r.lead.id, entry);
  }
  return [...byLead.values()].map(({ lead, views }) => {
    const socials = lead.branding?.socials ?? {};
    const reach = {
      whatsapp: waNumber(lead.phone),
      instagram: socials.instagram ?? null,
      facebook: socials.facebook ?? null,
      via: `${VIA[lead.contactMethod ?? ""] ?? "message"} ${whenSent(lead.contactedAt, now)}`,
    };
    const last = views[0].data;
    return {
      lead,
      info: {
        ...reach,
        views: views.length,
        firstAt: views[views.length - 1].at.toISOString(),
        lastAt: views[0].at.toISOString(),
        device: deviceOf(String(last.userAgent ?? "")),
        place: placeOf(last),
        contactedAt: lead.contactedAt?.toISOString() ?? null,
        signals: viewerSignals(views, reach, now),
      },
    };
  });
}

/** A social lead owed the demo-view follow-up: what the card shows (the view itself is on the row). */
export function socialViewer(l: SocialLead, now = Date.now()): ViewerInfo {
  const at = l.demoViewedAt ?? l.updatedAt;
  const via = `${l.channel === "whatsapp" ? "WhatsApp" : l.platform === "facebook" ? "Facebook" : "Instagram DM"} ${whenSent(l.contactedAt, now)}`;
  return {
    views: 1,
    firstAt: at.toISOString(),
    lastAt: at.toISOString(),
    device: "",
    place: "",
    via,
    contactedAt: l.contactedAt?.toISOString() ?? null,
    whatsapp: l.whatsapp,
    instagram: l.platform === "instagram" ? `https://www.instagram.com/${l.handle}/` : null,
    facebook: l.platform === "facebook" ? `https://www.facebook.com/${l.handle}` : l.facebookPage ? `https://www.facebook.com/${l.facebookPage}` : null,
    signals: [
      `Opened the site ${ago(at, now)}, after our ${via}.`,
      ...(now - at.getTime() < 24 * 3_600_000 ? ["Still fresh: send it now."] : []),
      "Reply in the same chat. Never say you saw them open it.",
    ],
  };
}

// ---------- the curated message ----------

export interface ViewerContext {
  business: string;
  firstName: string | null;
  niche: string | null;
  city: string | null;
  /** Services or recent work, their wording. */
  details: string[];
  demoUrl: string;
  /** "contact form yesterday", "Instagram DM on Tuesday". */
  via: string;
  /** The follow-up goes in the same chat as the first message (social), not a new app (website leads). */
  sameThread: boolean;
}

export function websiteViewerContext(l: Lead, info: ViewerInfo): ViewerContext {
  return {
    business: l.businessName,
    firstName: guessFirstName(l.primaryEmail ?? l.emails[0], l.businessName),
    niche: l.niche,
    city: parseCity(l.address),
    details: (l.branding?.services ?? []).slice(0, 5),
    demoUrl: l.demoUrl ?? "",
    via: info.via,
    sameThread: false,
  };
}

export function socialViewerContext(l: SocialLead, info: ViewerInfo): ViewerContext {
  return {
    business: l.displayName || `@${l.handle}`,
    firstName: null,
    niche: l.ai?.niche ?? l.category,
    city: null,
    details: [l.bio ?? "", ...l.posts.slice(0, 3).map((p) => (p.caption ?? "").slice(0, 120))].filter(Boolean),
    demoUrl: l.demoUrl ?? "",
    via: info.via,
    sameThread: true,
  };
}

const APP: Record<SocialChannel, string> = { whatsapp: "WhatsApp", instagram: "Instagram DM", messenger: "Facebook Messenger", email: "email" };
const MAX_CHARS = 600;
/** Telling them we track opens is creepy and kills the reply. */
const REVEALS_TRACKING = /\b(?:saw|see|seen|noticed|notice|spotted)\b[^.?!\n]{0,40}\b(?:open|opened|view|viewed|look|looked|check|checked|visit|visited)\b|\byou (?:opened|viewed|checked|visited|looked at)\b/i;

/** What's wrong with a viewer follow-up, or null when it can be sent. */
export function checkViewerMessage(text: string, demoUrl: string, signer = ""): string | null {
  if (!demoUrl || !text.includes(demoUrl)) return "demo link missing";
  if (!text.includes("?")) return "no question";
  if (signer && !text.split("\n").pop()!.includes(signer)) return "no sign-off (cut short?)";
  if ((text.match(/https?:\/\//g) ?? []).length > 1) return "more than one link";
  if (text.length > MAX_CHARS) return `too long (${text.length} chars)`;
  if (REVEALS_TRACKING.test(text)) return "says we saw them open it";
  if (/\bfree\b|guarantee|\$\s?\d|!!/i.test(text)) return "pushy wording";
  if (/\{\{|\[(?:your|name|first|business)[^\]]*\]/i.test(text)) return "placeholder left in";
  if (/[—–]|\s-\s/.test(text)) return "dash in text";
  return null;
}

/** Quotes and stray spaces off; every line its own paragraph, the way a quick chat message reads. */
export function tidyViewerMessage(raw: string): string {
  return stripDashes(raw.trim().replace(/^["']|["']$/g, ""))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Plain fallback when the AI is off or its draft fails the checks. */
export function viewerTemplate(c: ViewerContext, settings: Pick<Settings, "sender">): string {
  const { name, company } = settings.sender;
  const hi = `Hi ${c.firstName ?? "there"},`;
  const intro = c.sameThread
    ? `Just following up on the new ${c.business} website I made you:`
    : `${name} from ${company} here. We sent you a new version of the ${c.business} website by ${c.via}:`;
  return `${hi}\n\n${intro}\n${c.demoUrl}\n\nHappy to change anything first, like the photos, colors or wording. Want me to set it up for you?\n\n${name}`;
}

/** The curated follow-up for someone who opened their demo but hasn't replied. Never throws. */
export async function viewerMessage(c: ViewerContext, channel: SocialChannel, settings: Settings): Promise<{ text: string; generatedBy: "ai" | "template" }> {
  const fallback = { text: viewerTemplate(c, settings), generatedBy: "template" as const };
  if (!settings.ai.personalizeMessages || !aiAvailable() || !c.demoUrl) return fallback;
  const { name, company } = settings.sender;
  const raw = await askText({
    task: "write_viewer_follow_up",
    system: [
      `You write a short ${APP[channel]} message from ${name} at ${company}, a small web studio, to the owner of a ${c.niche || "local"} business.`,
      `${company} already built them a new version of their website and sent the link by ${c.via}. They haven't replied yet.`,
      c.sameThread
        ? "This goes in the same chat as that first message, as a light follow-up."
        : `This is a different app from the first message, so say in one short sentence who you are and that you sent it by ${c.via.replace(/ (?:earlier today|yesterday|on \w+(?: \d+)?)$/, "")}.`,
      "Goal: get any reply at all. Make answering effortless: end with one short, specific question tailored to their business that is easy to say yes to, like swapping in photos of their own jobs, adding a page for one of their services, or changing anything before you set it up.",
      "Mention one specific, true detail from the brief (a service, recent work or their town). Never invent facts.",
      "Never say or hint that you know they opened, viewed, visited or looked at the site.",
      `Open with "Hi ${c.firstName ?? "there"},". Include the demo link exactly once, on its own line. Sign off with just "${name}".`,
      `Tone: ${settings.ai.tone}. Under 60 words. Plain text, English, no emoji, no markdown, no prices, never the words free or guarantee.`,
      "Never use dashes (no em dash, no en dash, no spaced hyphen). Write like a person typing a quick message.",
      settings.ai.extraInstructions ? `Also: ${settings.ai.extraInstructions}` : "",
      "Return only the message.",
    ]
      .filter(Boolean)
      .join("\n"),
    user: [
      `Business: ${c.business}`,
      c.niche ? `Industry: ${c.niche}` : "",
      c.city ? `Town: ${c.city}` : "",
      c.details.length ? `Their services / recent work: ${c.details.join("; ")}` : "",
      `Demo link: ${c.demoUrl}`,
    ]
      .filter(Boolean)
      .join("\n"),
    mock: () => null,
    maxTokens: 300,
    temperature: 0.7,
  });
  if (!raw) return fallback;
  const text = tidyViewerMessage(raw);
  const problem = checkViewerMessage(text, c.demoUrl, name);
  if (problem) {
    console.warn(`[ai] viewer follow-up rejected: ${problem} | ${JSON.stringify(text.slice(0, 160))}`);
    return fallback;
  }
  return { text, generatedBy: "ai" };
}
