import { and, eq, gt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { leadEvents, leads, socialLeads } from "@/db/schema";
import { env } from "@/lib/env";
import { queueViewFollowUp } from "@/lib/outreach";
import { logEvent } from "@/lib/pipeline/leads";
import { handleSocialBuilderCallback } from "@/lib/social/build";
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

export async function handleDemoView(v: DemoView): Promise<{ ok: boolean; leadId?: number; message: string }> {
  const slug = viewSlug(v);
  if (!slug) return { ok: false, message: "slug or host is required" };
  const [lead] = await db.select().from(leads).where(or(eq(leads.demoSlug, slug), eq(leads.builderJobId, slug))).limit(1);

  if (!lead) {
    const [social] = await db.select({ id: socialLeads.id }).from(socialLeads)
      .where(or(eq(socialLeads.demoSlug, slug), eq(socialLeads.builderJobId, slug))).limit(1);
    if (!social) return { ok: false, message: `No lead for demo "${slug}"` };
    if (v.likelyBot || s(v.botReason) === "self") return { ok: true, leadId: social.id, message: "Bot view ignored" };
    return { ...(await handleSocialBuilderCallback({ leadId: social.id, status: "viewed" })), message: "View recorded" };
  }

  const message = describeView(v);
  let notified = false;
  if (!v.likelyBot && s(v.botReason) !== "self") {
    const [recent] = await db.select({ id: leadEvents.id }).from(leadEvents).where(and(
      eq(leadEvents.leadId, lead.id), eq(leadEvents.type, "demo_viewed"),
      gt(leadEvents.createdAt, new Date(Date.now() - PUSH_GAP_MS)), sql`${leadEvents.data}->>'notified' = 'true'`,
    )).limit(1);
    notified = !recent;
  }
  await logEvent(lead.id, "outreach", "demo_viewed", message, { ...v, device: deviceOf(s(v.userAgent)), notified });
  // A real view (not a scanner, not us) earns the one follow-up email; a failure here must not lose the view.
  if (!v.likelyBot && s(v.botReason) !== "self") await queueViewFollowUp(lead).catch((err) => console.error(`[views] follow-up for lead ${lead.id} failed:`, err));
  if (notified) {
    const lines = [`${placeOf(v)} on ${deviceOf(s(v.userAgent))}`, lead.phone ? `Phone: ${lead.phone}` : "", `${env.APP_URL}/leads/${lead.id}`];
    void notify(`Demo opened: ${lead.businessName}`, lines.filter(Boolean).join("\n"));
  }
  return { ok: true, leadId: lead.id, message: notified ? "View recorded, push sent" : "View recorded" };
}
