import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { leads, outreachMessages, socialLeads, type Lead, type SocialLead } from "@/db/schema";
import { runBuildJob } from "@/lib/builder";
import { isBlockedHost } from "@/lib/discovery/filters";
import { env } from "@/lib/env";
import { draftOutreach, formValuesFor, sentToday, type FormValues } from "@/lib/outreach";
import { isSuppressed, logEvent, normalizeDomain, transitionLead } from "@/lib/pipeline/leads";
import { scrapeSite } from "@/lib/scraper";
import { accounts } from "@/lib/session";
import { DEFAULT_SETTINGS, getSettings, nicheNames, type Settings } from "@/lib/settings";
import { runSocialBuildJob } from "@/lib/social/build";
import { OFFER_URL } from "@/lib/offer";
import { aiDraft, renderSocial, runSocialDraftJob } from "@/lib/social/draft";
import { profilePatch } from "@/lib/social/enrich";
import { logSocialEvent, normalizeHandle, profileUrl, transitionSocial } from "@/lib/social/leads";
import { aiVerdict } from "@/lib/social/qualify";
import { claimSocial, heldBy, recordSocialSent, viewFollowUpDraft, viewFollowUpDue } from "@/lib/social/sent";
import { chooseChannel } from "@/lib/social/signals";
import { socialViewer, socialViewerContext, VIEWER_DONE, viewerMessage, websiteViewerContext, websiteViewers, type ViewerInfo } from "@/lib/outreach/viewers";
import { SOCIAL_CHANNELS, type Branding, type ContactForm, type SocialAiVerdict, type SocialChannel, type SocialPost } from "@/lib/types";
import { aiAvailable } from "@/providers/ai";
import { facebookPages } from "@/providers/facebook";
import { instagramProfiles } from "@/providers/instagram";

/**
 * Server side of the Chrome extension (EXTENSION.md): what page the intern is
 * on, whether it's already a lead, and "Recreate": turn the page into a lead
 * and run it straight through scrape/enrich → build → draft, skipping the
 * qualify filters because a person picked it.
 */

export type PageKind = "website" | "instagram" | "facebook" | "unsupported";
export interface Page {
  kind: PageKind;
  handle?: string;
  domain?: string;
  name?: string;
}

const IG_RESERVED = new Set(["p", "reel", "reels", "tv", "explore", "accounts", "direct", "about", "legal", "developer", "web", "challenge", "privacy", "terms"]);
const FB_RESERVED = new Set([
  "groups", "watch", "marketplace", "events", "gaming", "reel", "reels", "photo", "photo.php", "photos", "story.php", "permalink.php", "login",
  "login.php", "home.php", "messages", "notifications", "search", "share", "sharer", "hashtag", "help", "policies", "privacy", "settings",
  "bookmarks", "friends", "saved", "ads", "business", "pages", "stories", "videos", "live", "fundraisers", "plugins", "dialog", "l.php",
]);

/** Which business a tab URL points at. */
export function parsePage(raw: string): Page {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { kind: "unsupported" };
  }
  if (!/^https?:$/.test(u.protocol)) return { kind: "unsupported" };
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  const parts = u.pathname.split("/").filter(Boolean);

  if (host === "instagram.com") {
    const first = parts[0]?.toLowerCase();
    // /stories/<handle>/... still names the account.
    const handle = first === "stories" ? parts[1] : first && !IG_RESERVED.has(first) ? first : undefined;
    const h = handle ? normalizeHandle("instagram", handle) : null;
    return h ? { kind: "instagram", handle: h, name: `@${h}` } : { kind: "unsupported" };
  }
  if (host === "facebook.com" || host === "fb.com" || host === "web.facebook.com") {
    const id = u.searchParams.get("id");
    if (parts[0] === "profile.php" && id && /^\d+$/.test(id)) return { kind: "facebook", handle: id, name: id };
    // /pages/<name>/<id> and /p/<name>-<id>/ are old and new page URLs.
    if ((parts[0] === "pages" || parts[0] === "p") && parts.length >= 2) {
      const tail = parts[0] === "pages" ? parts[2] : /(\d{6,})$/.exec(parts[1])?.[1];
      if (tail && /^\d+$/.test(tail)) return { kind: "facebook", handle: tail, name: decodeURIComponent(parts[1]).replace(/-\d+$/, "").replace(/-/g, " ") };
    }
    const first = parts[0]?.toLowerCase();
    const h = first && !FB_RESERVED.has(first) ? normalizeHandle("facebook", first) : null;
    return h ? { kind: "facebook", handle: h, name: h } : { kind: "unsupported" };
  }

  const domain = normalizeDomain(u.href);
  if (!domain || !domain.includes(".") || isBlockedHost(domain) || isOwnHost(domain) || /(^|\.)google\.[a-z.]+$/.test(domain)) return { kind: "unsupported" };
  return { kind: "website", domain, name: domain };
}

/** Ledo itself and the demos we host aren't businesses. */
function isOwnHost(domain: string): boolean {
  const app = normalizeDomain(env.APP_URL);
  return domain === app || domain === env.DEMO_BASE_DOMAIN || domain.endsWith(`.${env.DEMO_BASE_DOMAIN}`) || domain === "localhost";
}

// ---------- lead cards ----------

export type Stage = "queued" | "reading" | "building" | "drafting" | "ready" | "contacted" | "replied" | "closed" | "failed" | "rejected" | "skipped";

export interface LeadCard {
  kind: "website" | "social";
  id: number;
  name: string;
  platform?: "instagram" | "facebook";
  handle?: string;
  domain?: string;
  url: string;
  status: string;
  stage: Stage;
  stageLabel: string;
  demoUrl: string | null;
  draftReady: boolean;
  channel: string | null;
  followers: number | null;
  niche: string | null;
  error: string | null;
  claimedBy: string | null;
  contactedAt: string | null;
  contactedBy: string | null;
  createdAt: string;
  /** Opened the demo after our message: top of the queue, the draft is the follow-up. */
  viewedDemo?: boolean;
  /** Viewed-demo leads: what we know and how to reach them (the Viewed tab's guide). */
  viewer?: ViewerInfo;
  /** Handoff leads only: the form a person finishes in the extension. */
  contactForm?: ContactForm;
}

/** A job (or Recreate) holds the row right now. */
const busy = (lockedAt: Date | null) => !!lockedAt && Date.now() - lockedAt.getTime() < 15 * 60_000;
const iso = (d: Date | null) => d?.toISOString() ?? null;
/** Who holds the row, or null once the claim expired (the queue already treats expired claims as free). */
const liveClaim = (by: string | null, at: Date | null, minutes: number) => (by && at && Date.now() - at.getTime() < minutes * 60_000 ? by : null);
// shortcut: lookup/loadCard use the default claim window, not the saved setting; pass it through if admins change it.
const CLAIM_MIN = DEFAULT_SETTINGS.social.claimMinutes;

export function websiteCard(l: Lead, claimMinutes = CLAIM_MIN, viewer?: ViewerInfo): LeadCard {
  if (viewer && l.status === "contacted") return viewerCard(websiteCard(l, claimMinutes), viewer);
  const failedTry = !!l.lastError && l.attempts > 0;
  const [stage, label]: [Stage, string] = (() => {
    switch (l.status) {
      case "discovered":
        return busy(l.lockedAt) ? ["reading", "Reading their website…"] : failedTry ? ["failed", l.lastError!] : ["queued", "Waiting to be read"];
      case "qualified":
        return failedTry ? ["failed", l.lastError!] : busy(l.lockedAt) ? ["building", "Building the demo website…"] : ["building", "Waiting for the builder…"];
      case "building":
        return ["building", "Deploying the demo…"];
      case "demo_ready":
        return ["ready", l.demoUrl === OFFER_URL ? "Pitch ready to send" : "Demo is live"];
      case "handoff":
        return ["ready", `Send the contact form by hand: ${l.lastError ?? "the bot couldn't"}`];
      case "contacted":
        return ["contacted", "Messaged"];
      case "replied":
        return ["replied", "They replied"];
      case "disqualified":
        return ["rejected", "Disqualified: no way to contact them"];
      case "failed":
        return ["failed", l.lastError ?? "Failed"];
      default:
        return ["closed", l.status];
    }
  })();
  return {
    kind: "website",
    id: l.id,
    name: l.businessName,
    domain: l.domain,
    url: l.websiteUrl,
    status: l.status,
    stage,
    stageLabel: label,
    demoUrl: l.demoUrl,
    draftReady: l.status === "demo_ready" || l.status === "handoff" || l.status === "contacted",
    channel: l.status === "handoff" ? "form" : l.primaryEmail ? "email" : null,
    followers: null,
    niche: l.niche,
    error: stage === "failed" ? label : null,
    claimedBy: liveClaim(l.claimedBy, l.claimedAt, claimMinutes),
    contactedAt: iso(l.contactedAt),
    contactedBy: null,
    createdAt: l.createdAt.toISOString(),
    ...(l.status === "handoff" && l.contactForm ? { contactForm: l.contactForm } : {}),
  };
}

/** Website viewers reach the owner on a new app: WhatsApp, else their Instagram or Facebook page. */
const viewerChannel = (v: ViewerInfo): SocialChannel => (v.whatsapp ? "whatsapp" : v.instagram ? "instagram" : v.facebook ? "messenger" : "email");

function viewerCard(card: LeadCard, viewer: ViewerInfo): LeadCard {
  return { ...card, stage: "ready", stageLabel: "Opened the demo: send the follow-up", draftReady: true, viewedDemo: true, viewer, channel: viewerChannel(viewer) };
}

/** The viewer info of one website lead, or undefined when it isn't a warm viewer. */
async function viewerOf(l: Lead): Promise<ViewerInfo | undefined> {
  return l.status === "contacted" ? (await websiteViewers([l.id]))[0]?.info : undefined;
}

export function socialCard(l: SocialLead, claimMinutes = CLAIM_MIN): LeadCard {
  const where = l.platform === "instagram" ? "Instagram profile" : "Facebook page";
  const failedTry = !!l.lastError && l.attempts > 0;
  const [stage, label]: [Stage, string] = (() => {
    switch (l.status) {
      case "found":
        return busy(l.lockedAt) ? ["reading", `Reading their ${where}…`] : failedTry ? ["failed", l.lastError!] : ["queued", "Waiting for a profile check"];
      case "enriched":
        return ["queued", "Waiting for qualification"];
      case "qualified":
        return failedTry ? ["failed", l.lastError!] : ["building", "Building their website from their posts…"];
      case "building":
        return ["building", "Deploying the demo…"];
      case "demo_ready":
        return busy(l.lockedAt) ? ["drafting", "Writing the message…"] : ["ready", l.demoUrl === OFFER_URL ? "Waiting for its message" : "Demo is live"];
      case "ready":
        return ["ready", l.demoUrl === OFFER_URL ? "Message drafted" : "Demo is live, message drafted"];
      case "contacted":
        if (viewFollowUpDue(l)) return ["ready", "Viewed the demo: send the follow-up"];
        return ["contacted", `Messaged${l.contactedBy ? ` by ${l.contactedBy}` : ""}`];
      case "replied":
        return ["replied", "They replied"];
      case "rejected":
        return ["rejected", `Rejected: ${l.rejectReason ?? "didn't qualify"}`];
      case "skipped":
        return ["skipped", `Skipped${l.skipNote ? `: ${l.skipNote}` : ""}`];
      case "failed":
        return ["failed", l.lastError ?? "Failed"];
      default:
        return ["closed", l.status];
    }
  })();
  return {
    kind: "social",
    id: l.id,
    name: l.displayName || `@${l.handle}`,
    platform: l.platform,
    handle: l.handle,
    url: profileUrl(l),
    status: l.status,
    stage,
    stageLabel: label,
    demoUrl: l.demoUrl,
    draftReady: (l.status === "ready" && !!l.draft) || viewFollowUpDue(l),
    channel: l.channel ?? (l.demoUrl ? chooseChannel(l) : null),
    followers: l.followers,
    niche: l.ai?.niche ?? l.category,
    error: stage === "failed" ? label : null,
    claimedBy: liveClaim(l.claimedBy, l.claimedAt, claimMinutes),
    contactedAt: iso(l.contactedAt),
    contactedBy: l.contactedBy,
    createdAt: l.createdAt.toISOString(),
    ...(viewFollowUpDue(l) ? { viewedDemo: true, viewer: socialViewer(l) } : {}),
  };
}

export async function loadCard(kind: "website" | "social", id: number): Promise<LeadCard | null> {
  if (kind === "website") {
    const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
    return l ? websiteCard(l, CLAIM_MIN, await viewerOf(l)) : null;
  }
  const [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  return l ? socialCard(l) : null;
}

// ---------- lookup ----------

const likeSafe = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function lookup(url: string): Promise<{ page: Page; lead: LeadCard | null }> {
  const page = parsePage(url);
  if (page.kind === "website") {
    const d = page.domain!;
    const [w] = await db.select().from(leads).where(eq(leads.domain, d)).limit(1);
    if (w) return { page: { ...page, name: w.businessName }, lead: websiteCard(w, CLAIM_MIN, await viewerOf(w)) };
    const [s] = await db.select().from(socialLeads).where(sql`${socialLeads.externalUrls}::text ilike ${`%${likeSafe(d)}%`}`).limit(1);
    return { page, lead: s ? socialCard(s) : null };
  }
  if (page.kind === "instagram" || page.kind === "facebook") {
    const [s] = await db.select().from(socialLeads).where(and(eq(socialLeads.platform, page.kind), eq(socialLeads.handle, page.handle!))).limit(1);
    if (s) return { page: { ...page, name: s.displayName || page.name }, lead: socialCard(s) };
    const host = page.kind === "instagram" ? "instagram.com/" : "facebook.com/";
    const [w] = await db
      .select()
      .from(leads)
      .where(sql`(${leads.branding}->'socials')::text ilike ${`%${host}${likeSafe(page.handle!)}%`}`)
      .limit(1);
    return { page, lead: w ? websiteCard(w, CLAIM_MIN, await viewerOf(w)) : null };
  }
  return { page, lead: null };
}

// ---------- recreate ----------

const s = (max: number) => z.string().max(max * 4).transform((v) => v.slice(0, max)).optional();
const urls = (n: number) =>
  z
    .array(z.string().max(2000))
    .max(200)
    .optional()
    .transform((a) => (a ?? []).filter((u) => /^https:\/\/\S+$/.test(u)).slice(0, n));

export const snapshotSchema = z
  .object({
    title: s(300),
    description: s(1000),
    siteName: s(200),
    ogImage: s(2000),
    favicon: s(2000),
    logo: s(2000),
    images: urls(20),
    colors: z.array(z.string()).max(50).optional().transform((a) => (a ?? []).filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 6)),
    text: s(5000),
    emails: z.array(z.string().max(200)).max(50).optional().transform((a) => (a ?? []).filter((e) => z.email().safeParse(e).success).slice(0, 10)),
    phones: z.array(z.string().max(50)).max(50).optional().transform((a) => (a ?? []).slice(0, 5)),
    socials: z.array(z.string().max(500)).max(100).optional().transform((a) => (a ?? []).slice(0, 20)),
    profile: z
      .object({ name: s(200), bio: s(2000), followers: z.number().int().nonnegative().optional().nullable(), avatar: s(2000) })
      .optional(),
  })
  .partial();
export type Snapshot = z.infer<typeof snapshotSchema>;

export const recreateSchema = z.object({
  url: z.url().max(2000),
  kind: z.enum(["website", "instagram", "facebook"]),
  niche: z.string().trim().toLowerCase().max(120).optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => !v || /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(v), "Link must be 3-32 letters, numbers or hyphens"),
  snapshot: snapshotSchema.optional(),
});
export type RecreateInput = z.infer<typeof recreateSchema>;

export type RecreateResult =
  | { ok: true; lead: LeadCard; start: () => Promise<void> }
  | { ok: false; status: number; error: string; lead?: LeadCard };

/** Validate and create the lead. `start` runs the pipeline (call it after responding). */
export async function recreate(input: RecreateInput, user: string): Promise<RecreateResult> {
  const settings = await getSettings();
  const isSocial = input.kind !== "website";
  const offered = nicheNames(settings.niches, isSocial ? "social" : "website");
  const niche = input.niche || offered[0];
  if (!niche || !offered.includes(niche)) return { ok: false, status: 400, error: `Not offered yet: ${input.niche ?? "no niche"}. Add it in Settings → Niches.` };

  const page = parsePage(input.url);
  // The intern can override the detected type, e.g. a website that is really a link-in-bio.
  const existing = await lookup(input.url);
  if (input.slug && (await slugTaken(input.slug))) return { ok: false, status: 400, error: `${input.slug}.${env.DEMO_BASE_DOMAIN} is already used by another demo` };
  if (existing.lead) {
    // A person picking it beats the filters: waiting, rejected and failed leads start now.
    const lead = existing.lead;
    if (!RESTARTABLE.includes(lead.stage)) return { ok: false, status: 409, error: "already_a_lead", lead };
    if (input.slug) {
      const table = lead.kind === "website" ? leads : socialLeads;
      await db.update(table).set({ demoSlug: input.slug }).where(and(eq(table.id, lead.id), isNull(table.demoSlug)));
    }
    return { ok: true, lead: { ...lead, stage: "reading", stageLabel: "Starting…" }, start: () => restart(lead, user, niche) };
  }
  const snap = input.snapshot ?? {};

  if (!isSocial) {
    const domain = page.kind === "website" ? page.domain! : normalizeDomain(input.url);
    if (!domain) return { ok: false, status: 400, error: "That URL has no usable domain" };
    if (await isSuppressed([domain, ...(snap.emails ?? [])])) return { ok: false, status: 400, error: "This business is on the do-not-contact list" };
    const [row] = await db
      .insert(leads)
      .values({
        businessName: businessName(snap, domain),
        websiteUrl: new URL(input.url).origin,
        domain,
        niche,
        source: "extension",
        externalId: `extension:${user}`,
        phone: snap.phones?.[0] ?? null,
        emails: snap.emails ?? [],
        primaryEmail: snap.emails?.[0] ?? null,
        branding: snapshotBranding(snap),
        demoSlug: input.slug ?? null,
        notes: `Added by ${user} with the extension`,
        lockedAt: new Date(),
      })
      .onConflictDoNothing({ target: leads.domain })
      .returning();
    if (!row) return { ok: false, status: 409, error: "already_a_lead", lead: (await lookup(input.url)).lead ?? undefined };
    await logEvent(row.id, "discovery", "created", `Added by ${user} with the extension`);
    return { ok: true, lead: websiteCard(row), start: () => runWebsite(row.id, user) };
  }

  const platform = input.kind as "instagram" | "facebook";
  const handle = page.kind === platform ? page.handle! : normalizeHandle(platform, input.url);
  if (!handle) return { ok: false, status: 400, error: `Open the business's ${platform === "instagram" ? "Instagram profile" : "Facebook page"} first` };
  const p = snap.profile;
  const [row] = await db
    .insert(socialLeads)
    .values({
      platform,
      handle,
      foundVia: `extension · ${user}`,
      seedText: (p?.bio || snap.description || "").slice(0, 1000) || null,
      displayName: p?.name || snap.siteName || null,
      bio: p?.bio || snap.description || null,
      followers: p?.followers ?? null,
      profilePicUrl: p?.avatar || snap.ogImage || null,
      externalUrls: (snap.socials ?? []).filter((l) => !l.toLowerCase().includes(`/${handle}`)),
      posts: snapshotPosts(snap),
      demoSlug: input.slug ?? null,
      lockedAt: new Date(),
    })
    .onConflictDoNothing({ target: [socialLeads.platform, socialLeads.handle] })
    .returning();
  if (!row) return { ok: false, status: 409, error: "already_a_lead", lead: (await lookup(input.url)).lead ?? undefined };
  await logSocialEvent(row.id, "found", `Picked by ${user} with the extension`, { actor: user });
  return { ok: true, lead: socialCard(row), start: () => runSocial(row.id, user, niche) };
}

async function slugTaken(slug: string): Promise<boolean> {
  const [a] = await db.select({ id: leads.id }).from(leads).where(eq(leads.demoSlug, slug)).limit(1);
  const [b] = await db.select({ id: socialLeads.id }).from(socialLeads).where(eq(socialLeads.demoSlug, slug)).limit(1);
  return !!(a || b);
}

/** "Landscaping Company | FarWest Landscape | Boise" on farwestlandscape.net -> "FarWest Landscape": the title part that best matches the domain. */
export function businessName(snap: Snapshot, domain: string): string {
  if (snap.siteName?.trim()) return snap.siteName.trim().slice(0, 120);
  const label = domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  const parts = (snap.title ?? "").split(/\s+[|–—\-:·]\s+/).map((p) => p.trim()).filter((p) => p && !/^(home|welcome|homepage|home page)$/i.test(p));
  const score = (p: string) => {
    const words = p.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    return words.filter((w) => w.length > 2 && label.includes(w)).reduce((n, w) => n + w.length, 0);
  };
  const best = [...parts].sort((a, b) => score(b) - score(a))[0];
  return (best && score(best) > 0 ? best : parts[0] || domain.split(".")[0]).slice(0, 120);
}

function snapshotBranding(snap: Snapshot): Branding {
  const socials: Record<string, string> = {};
  for (const l of snap.socials ?? []) {
    const k = /instagram/.test(l) ? "instagram" : /facebook/.test(l) ? "facebook" : /tiktok/.test(l) ? "tiktok" : /wa\.me|whatsapp/.test(l) ? "whatsapp" : null;
    if (k && !socials[k]) socials[k] = l;
  }
  return {
    title: snap.siteName || snap.title,
    description: snap.description,
    logoUrl: snap.logo || undefined,
    faviconUrl: snap.favicon || undefined,
    colors: snap.colors,
    images: [...(snap.ogImage ? [snap.ogImage] : []), ...(snap.images ?? [])].slice(0, 12),
    socials,
    textSample: snap.text?.slice(0, 1500),
  };
}

function snapshotPosts(snap: Snapshot): SocialPost[] {
  return (snap.images ?? []).slice(0, 12).map((imageUrl) => ({ imageUrl, comments: [], tagged: [] }));
}

/** Scraped values win, but an empty scrape field keeps what the extension saw. */
function fillBranding(scraped: Branding | undefined, seen: Branding | null): Branding {
  const out: Record<string, unknown> = { ...(seen ?? {}) };
  for (const [k, v] of Object.entries(scraped ?? {})) {
    const empty = v == null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);
    if (!empty) out[k] = v;
  }
  return out as Branding;
}

async function failWith(kind: "website" | "social", id: number, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[ext] ${kind} lead ${id} failed:`, message);
  if (kind === "website") {
    const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
    if (l && l.status !== "demo_ready") await transitionLead(l, "failed", { stage: "build", message, patch: { lastError: message } });
  } else {
    const [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
    if (l && l.status !== "demo_ready" && l.status !== "ready") await transitionSocial(l, "failed", { message, patch: { lastError: message } });
  }
}

/** Read the site (the extension's snapshot covers sites that block us), then build. Never throws. */
async function runWebsite(id: number, user: string) {
  try {
    const [lead] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
    if (!lead) return;
    let result: Awaited<ReturnType<typeof scrapeSite>> | null = null;
    let scrapeError = "";
    try {
      const { ai } = await getSettings();
      result = await scrapeSite(lead.websiteUrl, {}, { useAi: ai.assistForms && aiAvailable() });
    } catch (err) {
      scrapeError = err instanceof Error ? err.message : String(err);
    }
    if (await isSuppressed([lead.domain, result?.domain, ...(result?.emails ?? [])])) {
      await transitionLead(lead, "suppressed", { stage: "scrape", message: "On the do-not-contact list" });
      return;
    }
    const emails = result?.emails.length ? result.emails : lead.emails;
    await transitionLead(lead, "qualified", {
      stage: "scrape",
      message: result
        ? `Picked by ${user} with the extension; read ${result.pagesCrawled.length} page(s)`
        : `Picked by ${user} with the extension; couldn't read the site (${scrapeError}), using what the extension saw`,
      patch: {
        branding: fillBranding(result?.branding, lead.branding),
        emails,
        primaryEmail: result?.primaryEmail ?? emails[0] ?? null,
        contactForm: result?.contactForm ?? null,
        phone: lead.phone || result?.phone || null,
        siteAudit: result?.siteAudit ?? lead.siteAudit,
        scrapedAt: new Date(),
      },
    });
    await runBuildJob({ leadId: id, limit: 1 });
  } catch (err) {
    await failWith("website", id, err);
  }
}

/** Fetch the profile (the snapshot fills gaps or stands in when the provider fails), qualify without filters, build, draft. Never throws. */
async function runSocial(id: number, user: string, niche: string) {
  try {
    const settings = await getSettings();
    const [lead] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
    if (!lead) return;
    let patch: Partial<SocialLead> = {};
    let note = "profile fetched";
    try {
      const map = lead.platform === "instagram" ? await instagramProfiles([lead.handle]) : await facebookPages([lead.handle]);
      const p = map.get(lead.handle);
      if (p) patch = profilePatch(p, lead, settings.social);
      else note = "profile not public; using what the extension saw";
    } catch (err) {
      note = `profile lookup failed (${err instanceof Error ? err.message : err}); using what the extension saw`;
    }
    const merged: Partial<SocialLead> = { ...patch };
    for (const k of ["displayName", "bio", "followers", "profilePicUrl"] as const) if (merged[k] == null) (merged as Record<string, unknown>)[k] = lead[k];
    if (!merged.posts?.length) merged.posts = lead.posts;
    if (!merged.externalUrls?.length) merged.externalUrls = lead.externalUrls;
    const full = { ...lead, ...merged } as SocialLead;

    const verdict = settings.social.useAi && aiAvailable() ? await aiVerdict(full, niche, "", settings).catch(() => null) : null;
    const ai: SocialAiVerdict = {
      ...(verdict ?? { isSeller: true, market: "", language: "", products: [], confidence: 1, reason: "" }),
      niche,
      nicheMatch: true,
      reason: `Picked by ${user}${verdict?.reason ? `; AI: ${verdict.reason}` : ""}`,
    };
    await transitionSocial(lead, "qualified", {
      message: `Picked by ${user} with the extension (${note})`,
      actor: user,
      patch: { ...merged, enrichedAt: merged.enrichedAt ?? new Date(), ai, qualifiedAt: new Date(), rejectReason: null },
    });
    await buildAndDraft(id);
  } catch (err) {
    await failWith("social", id, err);
  }
}

async function buildAndDraft(id: number) {
  await runSocialBuildJob({ leadId: id, limit: 1 });
  const [after] = await db.select({ status: socialLeads.status }).from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  if (after?.status === "demo_ready") await runSocialDraftJob({ leadId: id, limit: 1 });
}

const RESTARTABLE: Stage[] = ["queued", "rejected", "failed"];

/** Recreate on a waiting, rejected or failed lead: run it now from where it stopped. */
async function restart(card: LeadCard, user: string, niche: string) {
  try {
    if (card.kind === "website") {
      const [l] = await db.select().from(leads).where(eq(leads.id, card.id)).limit(1);
      if (!l) return;
      if (l.status === "discovered" || !l.scrapedAt) {
        await db.update(leads).set({ status: "discovered", lockedAt: new Date(), attempts: 0, lastError: null }).where(eq(leads.id, l.id));
        return runWebsite(l.id, user);
      }
      await transitionLead(l, "qualified", { stage: "build", message: `Retried by ${user} with the extension` });
      await runBuildJob({ leadId: l.id, limit: 1 });
      return;
    }
    const [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, card.id)).limit(1);
    if (!l) return;
    if (!l.qualifiedAt || l.status === "rejected") {
      await db.update(socialLeads).set({ status: "found", lockedAt: new Date(), attempts: 0, lastError: null }).where(eq(socialLeads.id, l.id));
      await logSocialEvent(l.id, "retry", `Retried by ${user} with the extension`, { actor: user });
      return runSocial(l.id, user, niche);
    }
    await transitionSocial(l, "qualified", { message: `Retried by ${user} with the extension`, actor: user });
    await buildAndDraft(l.id);
  } catch (err) {
    await failWith(card.kind, card.id, err);
  }
}

// ---------- draft & sent ----------

export const draftSchema = z.object({ channel: z.enum(SOCIAL_CHANNELS).optional(), regenerate: z.boolean().optional() });
export const sentSchema = z.object({
  text: z.string().trim().min(1, "The message is empty").max(5000),
  channel: z.enum([...SOCIAL_CHANNELS, "form"]).optional(),
  subject: z.string().max(300).optional(),
});

type Fail = { ok: false; status: number; error: string };

/** Interns sign as themselves ("areeba" -> "Areeba"); the admin keeps the sender profile's name. */
export function signerName(user: string, profileName: string): string {
  if (accounts().find((a) => a.user === user)?.role === "admin") return profileName;
  return user.charAt(0).toUpperCase() + user.slice(1);
}

/** Swap the profile's name for the signer's everywhere in the copy: covers templates, AI drafts and cached drafts alike. */
export function signAs(text: string, profileName: string, name: string): string {
  if (!profileName.trim() || profileName === name) return text;
  return text.replace(new RegExp(`\\b${profileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), name);
}

export async function draftFor(
  kind: "website" | "social",
  id: number,
  user: string,
  opts: z.infer<typeof draftSchema>,
): Promise<{ ok: true; text: string; channel: string; subject?: string } | Fail> {
  const settings = await getSettings();
  const res = await draftRaw(kind, id, user, opts, settings);
  if (!res.ok) return res;
  const from = settings.sender.name;
  const name = signerName(user, from);
  return { ...res, text: signAs(res.text, from, name), subject: res.subject && signAs(res.subject, from, name) };
}

async function draftRaw(
  kind: "website" | "social",
  id: number,
  user: string,
  opts: z.infer<typeof draftSchema>,
  settings: Settings,
): Promise<{ ok: true; text: string; channel: string; subject?: string } | Fail> {
  if (kind === "website") {
    const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
    if (!l) return { ok: false, status: 404, error: "Lead not found" };
    if (!l.demoUrl) return { ok: false, status: 409, error: "No demo yet" };
    const viewer = await viewerOf(l);
    if (viewer) {
      const holder = heldByOther(l, user, settings.social.claimMinutes);
      if (holder) return { ok: false, status: 409, error: `${holder} is already messaging this business` };
      await db.update(leads).set({ claimedBy: user, claimedAt: new Date() }).where(eq(leads.id, id));
      const channel = opts.channel ?? viewerChannel(viewer);
      if (channel !== "email") return { ok: true, channel, text: (await viewerMessage(websiteViewerContext(l, viewer), channel, settings)).text };
    }
    const copy = await draftOutreach(l, settings);
    const channel = opts.channel ?? (l.primaryEmail ? "email" : "instagram");
    const m = channel === "email" ? copy.email : copy.form;
    return { ok: true, text: m.body, subject: m.subject, channel };
  }

  let [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  if (!l) return { ok: false, status: 404, error: "Lead not found" };
  if (!l.demoUrl) return { ok: false, status: 409, error: "No demo yet" };
  if (l.status === "demo_ready") {
    await runSocialDraftJob({ leadId: id, limit: 1 });
    [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  }
  const holder = heldBy(l, user, settings.social.claimMinutes);
  if (holder) return { ok: false, status: 409, error: `${holder} is already messaging this seller` };
  await claimSocial(id, user, settings.social.claimMinutes);

  const channel: SocialChannel = opts.channel ?? l.channel ?? chooseChannel(l);
  const kindOfMsg = l.status === "contacted" ? "follow_up" : "initial";
  const subject = renderSocial(l, channel, kindOfMsg, settings).subject;
  if (kindOfMsg === "initial" && l.draft && !opts.regenerate && channel === l.channel) return { ok: true, text: l.draft, channel, subject };

  if (viewFollowUpDue(l) && channel !== "email") return { ok: true, channel, subject, text: (await viewerMessage(socialViewerContext(l, socialViewer(l)), channel, settings)).text };
  const useAi = kindOfMsg === "initial" && channel !== "email" && settings.ai.personalizeMessages && aiAvailable();
  const ai = useAi ? await aiDraft(l, channel, settings) : null;
  const text = ai ?? (viewFollowUpDue(l) ? viewFollowUpDraft(l, settings) : renderSocial(l, channel, kindOfMsg, settings).body);
  if (kindOfMsg === "initial" && (l.status === "ready" || l.status === "demo_ready")) {
    await db.update(socialLeads).set({ draft: text, channel, draftBy: ai ? "ai" : "template" }).where(eq(socialLeads.id, id));
  }
  return { ok: true, text, channel, subject };
}

export async function markSent(
  kind: "website" | "social",
  id: number,
  user: string,
  input: z.infer<typeof sentSchema>,
): Promise<{ ok: true; lead: LeadCard } | Fail> {
  if (kind === "website") {
    const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
    if (!l) return { ok: false, status: 404, error: "Lead not found" };
    if (!["demo_ready", "handoff", "contacted"].includes(l.status)) return { ok: false, status: 409, error: `Lead is ${l.status}` };
    const holder = heldByOther(l, user, await claimMinutes());
    if (holder) return { ok: false, status: 409, error: `${holder} is already sending this form` };
    const method = input.channel === "form" || input.channel === "email" ? input.channel : null;
    // Logged like a bot send so it counts toward the daily cap.
    if (method) {
      await db.insert(outreachMessages).values({
        leadId: id,
        channel: method,
        status: "sent",
        recipient: method === "form" ? (l.contactForm?.pageUrl ?? l.websiteUrl) : (l.primaryEmail ?? l.emails[0] ?? null),
        subject: input.subject ?? null,
        body: input.text,
        sentBy: user,
        sentAt: new Date(),
      });
    }
    await transitionLead(l, "contacted", {
      stage: "manual",
      message: `Messaged by ${user} on ${input.channel === "form" ? "their contact form" : (input.channel ?? "chat")} (extension)`,
      patch: { contactedAt: l.contactedAt ?? new Date(), contactMethod: method ?? l.contactMethod, claimedBy: null, claimedAt: null },
      data: { by: user, channel: input.channel, text: input.text },
    });
    // A warm viewer followed up by a person leaves the Viewed tab.
    if (l.status === "contacted" && (await viewerOf(l))) await logEvent(id, "outreach", VIEWER_DONE, `Demo-view follow-up sent by ${user} on ${input.channel ?? "chat"}`, { by: user, channel: input.channel, text: input.text });
    return { ok: true, lead: (await loadCard("website", id))! };
  }
  if (input.channel === "form") return { ok: false, status: 400, error: "Social leads have no contact form" };
  const settings = await getSettings();
  let [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  if (!l) return { ok: false, status: 404, error: "Lead not found" };
  // Copied straight from a fresh demo before the draft job ran: it's ready now.
  if (l.status === "demo_ready") {
    await transitionSocial(l, "ready", { message: `Drafted by ${user} in the extension`, actor: user, patch: { draft: input.text, channel: input.channel ?? chooseChannel(l), draftBy: "template" } });
    [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  }
  try {
    await recordSocialSent(l, user, input.text, settings, input.channel);
  } catch (err) {
    return { ok: false, status: 409, error: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true, lead: (await loadCard("social", id))! };
}

// ---------- queue ----------

export type QueueTab = "ready" | "mine" | "forms" | "viewed";
/** Queue filter; null = all. */
export type QueuePlatform = "instagram" | "facebook" | "website" | null;

export async function queue(
  tab: QueueTab,
  user: string,
  q: string,
  claimMinutes: number,
  platform: QueuePlatform = null,
): Promise<{ items: LeadCard[]; note?: string; counts: QueueCounts }> {
  const term = q.trim() ? `%${likeSafe(q.trim())}%` : null;
  const socialTerm = term ? or(ilike(socialLeads.handle, term), ilike(socialLeads.displayName, term)) : undefined;
  const webTerm = term ? or(ilike(leads.businessName, term), ilike(leads.domain, term)) : undefined;
  // A website filter matches no social lead, a social one no website lead.
  const socialQ = and(socialTerm, platform === "website" ? sql`false` : platform ? eq(socialLeads.platform, platform) : undefined);
  const webQ = and(webTerm, platform && platform !== "website" ? sql`false` : undefined);
  // Totals per platform (search applies, platform filter doesn't), since the list itself stops at 50.
  const n = sql<number>`count(*)::int`;
  const socialCounts = async (where: SQL | undefined) =>
    Object.fromEntries((await db.select({ p: socialLeads.platform, n }).from(socialLeads).where(and(where, socialTerm)).groupBy(socialLeads.platform)).map((r) => [r.p, r.n]));
  const webCount = async (where: SQL | undefined) => (await db.select({ n }).from(leads).where(and(where, webTerm)))[0]?.n ?? 0;

  if (tab === "forms") {
    // Hand sends count toward the same daily cap as the bot's.
    const { limits } = await getSettings();
    if ((await sentToday()) >= limits.dailyOutreachCap) return { items: [], note: `Daily cap of ${limits.dailyOutreachCap} reached. More tomorrow.`, counts: {} };
    const free = or(isNull(leads.claimedBy), eq(leads.claimedBy, user), sql`${leads.claimedAt} < now() - make_interval(mins => ${claimMinutes})`);
    const where = and(eq(leads.status, "handoff"), free);
    // Skipped-for-now forms (deferForm) go last, oldest skip first.
    const deferred = sql`${leads.claimedBy} is null and ${leads.claimedAt} is not null`;
    const order = [deferred, sql`case when ${deferred} then ${leads.claimedAt} end`, leads.demoReadyAt];
    const [rows, website] = await Promise.all([db.select().from(leads).where(and(where, webQ)).orderBy(...order).limit(50), webCount(where)]);
    return { items: rows.map((l) => websiteCard(l, claimMinutes)), counts: { website } };
  }

  if (tab === "mine") {
    const mineS = eq(socialLeads.foundVia, `extension · ${user}`);
    const mineW = eq(leads.externalId, `extension:${user}`);
    const [s, w, sc, website] = await Promise.all([
      db.select().from(socialLeads).where(and(mineS, socialQ)).orderBy(desc(socialLeads.createdAt)).limit(50),
      db.select().from(leads).where(and(mineW, webQ)).orderBy(desc(leads.createdAt)).limit(50),
      socialCounts(mineS),
      webCount(mineW),
    ]);
    return {
      items: [...s.map((l) => socialCard(l, claimMinutes)), ...w.map((l) => websiteCard(l, claimMinutes))].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50),
      counts: { ...sc, website },
    };
  }

  // Social leads only: website leads are contacted by the outreach bot (form/email), and the ones it can't send
  // are in Forms. Listing them here too let a person message a business the bot was about to contact.
  const free = or(isNull(socialLeads.claimedBy), eq(socialLeads.claimedBy, user), sql`${socialLeads.claimedAt} < now() - make_interval(mins => ${claimMinutes})`);
  // "viewed": contacted leads that just opened their demo (viewFollowUp), on their own tab.
  const viewed = and(eq(socialLeads.status, "contacted"), eq(socialLeads.viewFollowUp, "due"));
  const where = and(tab === "viewed" ? viewed : inArray(socialLeads.status, ["ready", "demo_ready"]), free);
  const [s, counts, web] = await Promise.all([
    db.select().from(socialLeads).where(and(where, socialQ)).orderBy(sql`coalesce(${viewed}, false) desc`, desc(socialLeads.demoReadyAt)).limit(50),
    socialCounts(where),
    tab === "viewed" ? websiteViewers() : Promise.resolve([]),
  ]);
  const needle = q.trim().toLowerCase();
  const warm = web.filter(({ lead: l }) => !heldByOther(l, user, claimMinutes) && (!needle || `${l.businessName} ${l.domain}`.toLowerCase().includes(needle)));
  const webCards = platform && platform !== "website" ? [] : warm.map(({ lead, info }) => websiteCard(lead, claimMinutes, info));
  const socialCards = platform === "website" ? [] : s.map((l) => socialCard(l, claimMinutes));
  // Newest view first across both kinds; the Queue tab keeps its own order.
  const items = tab === "viewed" ? [...webCards, ...socialCards].sort((a, b) => (b.viewer?.lastAt ?? "").localeCompare(a.viewer?.lastAt ?? "")).slice(0, 50) : socialCards.sort(queueOrder);
  return { items, counts: tab === "viewed" ? { ...counts, website: warm.length } : counts };
}

/** Viewed-demo follow-ups first, then leads with a draft ready (sort is stable, so the DB order stays within each). */
export const queueOrder = (a: Pick<LeadCard, "viewedDemo" | "draftReady">, b: Pick<LeadCard, "viewedDemo" | "draftReady">) =>
  Number(!!b.viewedDemo) - Number(!!a.viewedDemo) || Number(b.draftReady) - Number(a.draftReady);

/** Lead totals per platform for a queue tab. */
export type QueueCounts = Partial<Record<"instagram" | "facebook" | "website", number>>;

/** Delete a lead for good. Contacted ones stay so nobody messages them twice. */
export async function removeLead(kind: "website" | "social", id: number): Promise<{ ok: true } | Fail> {
  const card = await loadCard(kind, id);
  if (!card) return { ok: false, status: 404, error: "Lead not found" };
  if (["contacted", "replied", "closed"].includes(card.stage) || card.viewedDemo) return { ok: false, status: 409, error: "Already contacted, can't remove" };
  if (kind === "website") await db.delete(leads).where(eq(leads.id, id));
  else await db.delete(socialLeads).where(eq(socialLeads.id, id));
  return { ok: true };
}

// ---------- handoff forms ----------

const claimMinutes = async () => (await getSettings()).social.claimMinutes;

/** Null when `user` may work the lead, otherwise who holds it. */
function heldByOther(l: Pick<Lead, "claimedBy" | "claimedAt">, user: string, minutes: number): string | null {
  if (!l.claimedBy || l.claimedBy === user || !l.claimedAt) return null;
  return Date.now() - l.claimedAt.getTime() > minutes * 60_000 ? null : l.claimedBy;
}

/** Claim a handoff lead and return what Fill types into its form (sender profile + AI draft). */
export async function formFor(id: number, user: string): Promise<{ ok: true; form: ContactForm; values: FormValues } | Fail> {
  const settings = await getSettings();
  const minutes = settings.social.claimMinutes;
  const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
  if (!l) return { ok: false, status: 404, error: "Lead not found" };
  if (l.status !== "handoff" || !l.contactForm) return { ok: false, status: 409, error: `Lead is ${l.status}, not waiting for a person` };
  const [claimed] = await db
    .update(leads)
    .set({ claimedBy: user, claimedAt: new Date() })
    .where(
      and(
        eq(leads.id, id),
        eq(leads.status, "handoff"),
        or(isNull(leads.claimedBy), eq(leads.claimedBy, user), sql`${leads.claimedAt} < now() - make_interval(mins => ${minutes})`),
      ),
    )
    .returning({ id: leads.id });
  if (!claimed) return { ok: false, status: 409, error: `${heldByOther(l, user, minutes) ?? "Someone"} is already sending this form` };
  const copy = await draftOutreach(l, settings);
  const from = settings.sender.name;
  const name = signerName(user, from);
  const signed = { ...settings, sender: { ...settings.sender, name } };
  const form = { ...copy.form, subject: signAs(copy.form.subject, from, name), body: signAs(copy.form.body, from, name) };
  return { ok: true, form: l.contactForm, values: formValuesFor(l, signed, form) };
}

export const skipSchema = z.object({ reason: z.string().trim().min(1, "Say why").max(300) });

/** The person couldn't send it (form broken, site down): mark it failed; retry-failed puts it back on outreach later. */
export async function skipForm(id: number, user: string, reason: string): Promise<{ ok: true; lead: LeadCard } | Fail> {
  const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
  if (!l) return { ok: false, status: 404, error: "Lead not found" };
  if (l.status !== "handoff") return { ok: false, status: 409, error: `Lead is ${l.status}` };
  const holder = heldByOther(l, user, await claimMinutes());
  if (holder) return { ok: false, status: 409, error: `${holder} is already sending this form` };
  const message = `Skipped by ${user}: ${reason}`;
  await transitionLead(l, "failed", { stage: "outreach", message, patch: { lastError: message, claimedBy: null, claimedAt: null }, data: { by: user } });
  return { ok: true, lead: (await loadCard("website", id))! };
}

/** Skip for now: release the form and send it to the back of the Forms queue (claimedBy null + claimedAt set = pushed back). */
export async function deferForm(id: number, user: string): Promise<{ ok: true; lead: LeadCard } | Fail> {
  const [l] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
  if (!l) return { ok: false, status: 404, error: "Lead not found" };
  if (l.status !== "handoff") return { ok: false, status: 409, error: `Lead is ${l.status}` };
  const holder = heldByOther(l, user, await claimMinutes());
  if (holder) return { ok: false, status: 409, error: `${holder} is already sending this form` };
  await db.update(leads).set({ claimedBy: null, claimedAt: new Date() }).where(eq(leads.id, id));
  return { ok: true, lead: (await loadCard("website", id))! };
}

/** The person couldn't send a social lead's message (chat won't open, account gone): park it as skipped. */
export async function skipSocial(id: number, user: string, note: string): Promise<{ ok: true; lead: LeadCard } | Fail> {
  const [l] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  if (!l) return { ok: false, status: 404, error: "Lead not found" };
  if (!["demo_ready", "ready"].includes(l.status)) return { ok: false, status: 409, error: `Lead is ${l.status}` };
  const holder = heldBy(l, user, await claimMinutes());
  if (holder) return { ok: false, status: 409, error: `${holder} is already messaging this lead` };
  await transitionSocial(l, "skipped", {
    message: `Skipped by ${user}: ${note}`,
    actor: user,
    patch: { skipReason: "cant_message", skipNote: note, claimedBy: null, claimedAt: null, followUpAt: null },
  });
  return { ok: true, lead: (await loadCard("social", id))! };
}
