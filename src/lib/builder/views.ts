import { and, eq, gt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { leadEvents, leads, socialLeads } from "@/db/schema";
import { env } from "@/lib/env";
import { queueViewFollowUp } from "@/lib/outreach";
import { logEvent } from "@/lib/pipeline/leads";
import { handleSocialBuilderCallback } from "@/lib/social/build";
import { logSocialEvent } from "@/lib/social/leads";
import { notify } from "@/providers/hnotis";

/**
 * Demo views: Kyne Studio posts `{ event: "viewed", slug, host, ip, city, …, likelyBot, botReason }` to
 * /api/webhooks/builder each time a Ledo demo page is opened. Every view is stored; only real
 * (not bot, not self) views push to hNotis, at most once per lead per PUSH_GAP.
 */
export type DemoView = Record<string, unknown>;
const PUSH_GAP_MS = 6 * 60 * 60 * 1000;

const s = (x: unknown) => (typeof x === "string" || typeof x === "number" ? String(x).trim().slice(0, 500) : "");

/** Demo subdomain: `slug`, else the first label of `host`. */
export const viewSlug = (v: DemoView) => (s(v.slug) || s(v.host).split(".")[0]).toLowerCase();

/** "iPhone Safari", "Windows Edge", "Android Chrome"… from a user-agent. */
export function deviceOf(ua: string): string {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android"
    : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux|CrOS/.test(ua) ? "Linux" : "";
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /OPR\//.test(ua) ? "Opera"
    : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [os, browser].filter(Boolean).join(" ") || "unknown device";
}

/** "Austin, TX (Comcast)". */
export function placeOf(v: DemoView): string {
  const place = [s(v.city), s(v.regionCode) || s(v.region)].filter(Boolean).join(", ") || s(v.country) || "unknown location";
  return s(v.asOrganization) ? `${place} (${s(v.asOrganization)})` : place;
}

/** Timeline message for one view. */
export function describeView(v: DemoView): string {
  if (s(v.botReason) === "self") return `Demo opened by you (${s(v.country) || "self"})`;
  if (v.likelyBot) return `Demo opened by a link scanner (${s(v.asOrganization) || s(v.botReason) || "bot"})`;
  return `Demo opened from ${placeOf(v)} on ${deviceOf(s(v.userAgent))}`;
}

/**
 * Instagram/Messenger fetch a DM's link the moment it's sent, and mail/form security scanners open it within minutes,
 * from browser-like clients that pass the builder's bot check. A view this soon after our message is that, not the owner.
 */
const SCAN_WINDOW_MS = 3 * 60 * 1000;
/** Security vendors, clouds and VPNs whose views slip past the builder's datacenter list (seen in our own view log). */
const SCANNER_ORG =
  /palo alto|barracuda|proofpoint|mimecast|cisco|ironport|zscaler|forcepoint|fortinet|sophos|trend ?micro|symantec|broadcom|mcafee|trellix|check ?point|cloudflare|akamai|microsoft|google|amazon|digitalocean|ovh|hetzner|linode|vultr|oracle|leaseweb|datacamp|pitline|m247|light node|web2objects|\bvpn\b|hosting|data ?cent(?:er|re)/i;

/**
 * Why a demo view isn't the business owner, or "" when it may be. Their link only reaches them in our message,
 * so a view before contactedAt is us (the extension, the dashboard). `at` is when the view happened.
 */
export function viewSkip(v: DemoView, contactedAt: Date | null, at = Date.now()): string {
  if (s(v.botReason) === "self") return "self";
  if (v.likelyBot) return s(v.botReason) || "bot";
  if (SCANNER_ORG.test(s(v.asOrganization))) return `scanner network: ${s(v.asOrganization)}`;
  if (!contactedAt) return "before our message";
  if (at < contactedAt.getTime()) return "before our message";
  if (at - contactedAt.getTime() < SCAN_WINDOW_MS) return "link scan right after our message";
  return "";
}

export async function handleDemoView(v: DemoView): Promise<{ ok: boolean; leadId?: number; message: string }> {
  const slug = viewSlug(v);
  if (!slug) return { ok: false, message: "slug or host is required" };
  const [lead] = await db.select().from(leads).where(or(eq(leads.demoSlug, slug), eq(leads.builderJobId, slug))).limit(1);

  if (!lead) {
    const [social] = await db.select({ id: socialLeads.id, contactedAt: socialLeads.contactedAt }).from(socialLeads)
      .where(or(eq(socialLeads.demoSlug, slug), eq(socialLeads.builderJobId, slug))).limit(1);
    if (!social) return { ok: false, message: `No lead for demo "${slug}"` };
    const skip = viewSkip(v, social.contactedAt);
    // Kept on the timeline with the visitor data, so a wrong call can be checked later.
    await logSocialEvent(social.id, skip ? "demo_view_ignored" : "demo_view", skip ? `Demo opened, not counted (${skip}): ${placeOf(v)}` : describeView(v), { data: { ...v, device: deviceOf(s(v.userAgent)) } });
    if (skip) return { ok: true, leadId: social.id, message: `View ignored: ${skip}` };
    return { ...(await handleSocialBuilderCallback({ leadId: social.id, status: "viewed" })), message: "View recorded" };
  }

  const skip = viewSkip(v, lead.contactedAt);
  const message = skip && !v.likelyBot && s(v.botReason) !== "self" ? `Demo opened, not counted (${skip}): ${placeOf(v)}` : describeView(v);
  let notified = false;
  if (!skip) {
    const [recent] = await db.select({ id: leadEvents.id }).from(leadEvents).where(and(
      eq(leadEvents.leadId, lead.id), eq(leadEvents.type, "demo_viewed"),
      gt(leadEvents.createdAt, new Date(Date.now() - PUSH_GAP_MS)), sql`${leadEvents.data}->>'notified' = 'true'`,
    )).limit(1);
    notified = !recent;
  }
  // Every view is kept (the Viewed tab re-checks them with viewSkip, so a better filter applies to old views too).
  await logEvent(lead.id, "outreach", "demo_viewed", message, { ...v, device: deviceOf(s(v.userAgent)), notified, ...(skip ? { skip } : {}) });
  // A real view (not a scanner, not us) earns the one follow-up email; a failure here must not lose the view.
  if (!skip) await queueViewFollowUp(lead).catch((err) => console.error(`[views] follow-up for lead ${lead.id} failed:`, err));
  if (notified) {
    const lines = [`${placeOf(v)} on ${deviceOf(s(v.userAgent))}`, lead.phone ? `Phone: ${lead.phone}` : "", `${env.APP_URL}/leads/${lead.id}`];
    void notify(`Demo opened: ${lead.businessName}`, lines.filter(Boolean).join("\n"));
  }
  return { ok: true, leadId: lead.id, message: notified ? "View recorded, push sent" : "View recorded" };
}
