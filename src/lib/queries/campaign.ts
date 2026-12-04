import postgres from "postgres";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { env } from "@/lib/env";
import { leadCode, nicheLabel, pitchVariant, type PitchVariant } from "@/lib/offer";

/**
 * The products campaign (quotes + posts pitch): every lead that got a message linking quotes/posts.kyne.dev,
 * joined with what happened next. Replies come from Ledo (inbox, /social "Got reply", status buttons);
 * opens, video plays and contact forms come from the landing pages' own DB (hosting/, KYNE_OFFERS_DATABASE_URL)
 * through the 4-char code on each pitch link, quotes.kyne.dev/<code> (src/lib/offer.ts leadCode). The first forms on
 * 12-04 went out with ?r=w<id> instead; both are matched.
 */

const PITCH_RE = "(quotes|posts)\\.kyne\\.dev";

export const CHANNEL_LABEL: Record<string, string> = {
  form: "Contact form",
  email: "Email",
  instagram: "Instagram DM",
  messenger: "Facebook comment",
  whatsapp: "WhatsApp",
  "social-email": "Email (social)",
};

export interface Pitched {
  ref: string;
  leadId: number;
  kind: "website" | "social";
  name: string;
  variant: PitchVariant;
  channel: string;
  niche: string;
  sentAt: Date;
  repliedAt: Date | null;
  replyCategory: string | null;
  won: boolean;
  viewedAt: Date | null;
  watched: boolean;
  formAt: Date | null;
  purchase: boolean;
  /** For matching a landing-page form that came in without a ref (kyne.dev/contact). */
  domain: string | null;
  phone: string | null;
}

export interface OffersContact {
  ref: string | null;
  at: Date;
  name: string | null;
  business: string | null;
  contact: string;
  purchase: boolean;
}

export interface OffersData {
  visits: { ref: string; viewedAt: Date | null; watched: boolean }[];
  contacts: OffersContact[];
}

type Row = Record<string, unknown>;
const d = (v: unknown) => (v ? new Date(v as string) : null);

async function pitchedLeads(): Promise<Pitched[]> {
  const [web, social] = await Promise.all([
    db.execute<Row>(sql`
      select distinct on (l.id) l.id, l.business_name as name, l.niche, l.domain, l.phone, m.channel, l.status,
             coalesce(m.sent_at, m.created_at) as sent_at,
             (select min(e.created_at) from lead_events e where e.lead_id = l.id and e.to_status = 'replied') as replied_at,
             l.updated_at
        from outreach_messages m join leads l on l.id = m.lead_id
       where m.status = 'sent' and not m.dry_run and m.body ~ ${PITCH_RE}
       order by l.id, coalesce(m.sent_at, m.created_at)`),
    db.execute<Row>(sql`
      select distinct on (s.id) s.id, coalesce(s.display_name, s.handle) as name, coalesce(s.ai->>'niche', s.category) as niche,
             s.business_phone as phone, m.channel, s.status, m.created_at as sent_at, s.replied_at, s.reply_category, s.updated_at
        from social_messages m join social_leads s on s.id = m.lead_id
       where m.direction = 'out' and m.kind = 'initial' and not m.dry_run and m.body ~ ${PITCH_RE}
       order by s.id, m.created_at`),
  ]);
  const base = (r: Row, kind: Pitched["kind"]): Pitched => {
    const id = Number(r.id);
    const status = String(r.status);
    // Marked replied/won by hand without a timeline event: fall back to the last update.
    const repliedAt = d(r.replied_at) ?? (["replied", "won"].includes(status) ? d(r.updated_at) : null);
    return {
      ref: leadCode(kind, id),
      leadId: id,
      kind,
      name: String(r.name ?? ""),
      variant: pitchVariant(id),
      channel: kind === "social" && r.channel === "email" ? "social-email" : String(r.channel),
      niche: nicheLabel(r.niche as string | null),
      sentAt: d(r.sent_at)!,
      repliedAt,
      replyCategory: (r.reply_category as string | null) ?? null,
      won: status === "won",
      viewedAt: null,
      watched: false,
      formAt: null,
      purchase: false,
      domain: (r.domain as string | null) ?? null,
      phone: (r.phone as string | null) ?? null,
    };
  };
  return [...web.map((r) => base(r, "website")), ...social.map((r) => base(r, "social"))];
}

let offersClient: postgres.Sql | null = null;

/** Landing-page side. null = not configured or unreachable (the page says so instead of failing). */
async function offersData(since: Date | null): Promise<OffersData | null> {
  if (!env.KYNE_OFFERS_DATABASE_URL) return null;
  offersClient ??= postgres(env.KYNE_OFFERS_DATABASE_URL, { max: 2, idle_timeout: 30, connect_timeout: 8 });
  const from = since ?? new Date();
  try {
    const [visits, contacts] = await Promise.all([
      offersClient<Row[]>`
        select ref, min(created_at) filter (where event = 'view' and not exists (
                 -- Link scanners open quotes + posts within a second of each other (a person can't), often in bursts
                 -- for a minute or two: views within 10 min of such a pair are the scanner, not a person.
                 select 1 from visits a join visits b on b.ref = a.ref and b.site <> a.site and b.event = 'view'
                  where a.ref = v.ref and a.event = 'view' and abs(extract(epoch from a.created_at - b.created_at)) < 3
                    and v.created_at between a.created_at - interval '10 minutes' and a.created_at + interval '10 minutes')) as viewed_at,
               bool_or(event = 'watch') as watched
          from visits v group by ref`,
      offersClient<Row[]>`
        select coalesce(substring(extra->>'page' from '[?&]r=([ws][0-9]+)'), substring(extra->>'page' from '^https?://[^/]+/([a-z0-9]{3,10})(?:[?#]|$)')) as ref, created_at, name, business, contact,
               coalesce(extra->>'intent' = 'purchase', false) as purchase
          from leads where created_at >= ${from} order by created_at`,
    ]);
    return {
      visits: visits.map((v) => ({ ref: String(v.ref), viewedAt: d(v.viewed_at), watched: Boolean(v.watched) })),
      contacts: contacts.map((c) => ({
        ref: (c.ref as string | null) ?? null,
        at: d(c.created_at)!,
        name: (c.name as string | null) ?? null,
        business: (c.business as string | null) ?? null,
        contact: String(c.contact),
        purchase: Boolean(c.purchase),
      })),
    };
  } catch (e) {
    console.error("[campaign] kyne_offers DB unreachable", e);
    return null;
  }
}

const words = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const last10 = (s: string | null) => (s ?? "").replace(/\D/g, "").slice(-10);

/**
 * Join landing-page data onto the pitched leads. A form without a ref (they typed kyne.dev/contact) is matched on
 * email domain, phone or business name; whatever still matches nothing comes back as `unmatched`.
 */
export function attach(leads: Pitched[], offers: OffersData | null): { leads: Pitched[]; unmatched: OffersContact[] } {
  if (!offers) return { leads, unmatched: [] };
  // The code, plus the ?r=w<id> / s<id> ref the first 12-04 forms carried.
  const byRef = new Map(leads.flatMap((l) => [[l.ref, l], [`${l.kind === "website" ? "w" : "s"}${l.leadId}`, l]] as const));
  for (const v of offers.visits) {
    const l = byRef.get(v.ref);
    if (!l) continue;
    l.viewedAt = v.viewedAt;
    l.watched = v.watched;
  }
  const unmatched: OffersContact[] = [];
  for (const c of offers.contacts) {
    const mail = c.contact.includes("@") ? c.contact.split("@")[1]!.toLowerCase() : "";
    const phone = last10(c.contact);
    const biz = words(c.business);
    const l =
      (c.ref ? byRef.get(c.ref) : undefined) ??
      leads.find(
        (x) =>
          (mail && x.domain && (mail === x.domain || mail.endsWith(`.${x.domain}`))) ||
          (phone.length === 10 && last10(x.phone) === phone) ||
          (biz.length > 3 && words(x.name) === biz),
      );
    if (!l) {
      unmatched.push(c);
      continue;
    }
    l.formAt ??= c.at;
    l.purchase ||= c.purchase;
    // A visitor who filled the form saw the page even if the beacon missed it.
    l.viewedAt ??= c.at;
  }
  return { leads, unmatched };
}

/** First answer of any kind: a reply in Ledo or a landing-page form. */
export const respondedAt = (l: Pitched) =>
  [l.repliedAt, l.formAt].filter((x): x is Date => !!x).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

export interface Tally {
  reached: number;
  opened: number;
  watched: number;
  responded: number;
  interested: number;
  purchases: number;
}

export function tally(list: Pitched[]): Tally {
  const t: Tally = { reached: 0, opened: 0, watched: 0, responded: 0, interested: 0, purchases: 0 };
  for (const l of list) {
    t.reached++;
    if (l.viewedAt) t.opened++;
    if (l.watched) t.watched++;
    if (respondedAt(l)) t.responded++;
    if (l.formAt || l.won || l.replyCategory === "interested" || l.replyCategory === "question") t.interested++;
    if (l.purchase || l.won) t.purchases++;
  }
  return t;
}

export function groupBy<K extends string>(list: Pitched[], key: (l: Pitched) => K): { key: K; A: Tally; B: Tally; all: Tally }[] {
  const m = new Map<K, Pitched[]>();
  for (const l of list) m.set(key(l), [...(m.get(key(l)) ?? []), l]);
  return [...m.entries()]
    .map(([k, ls]) => ({ key: k, A: tally(ls.filter((l) => l.variant === "A")), B: tally(ls.filter((l) => l.variant === "B")), all: tally(ls) }))
    .sort((a, b) => b.all.reached - a.all.reached);
}

/**
 * Which pitch is ahead on one rate, with a plain two-proportion z-test so a lucky week isn't called a winner.
 * Needs 30+ reached per side before it says anything.
 */
export function verdict(a: { n: number; k: number }, b: { n: number; k: number }): { leader: PitchVariant | null; sure: 95 | 90 | null; text: string } {
  if (a.n < 30 || b.n < 30) return { leader: null, sure: null, text: `Too early: needs 30+ reached per pitch (A ${a.n}, B ${b.n})` };
  const pa = a.k / a.n, pb = b.k / b.n, p = (a.k + b.k) / (a.n + b.n);
  if (pa === pb) return { leader: null, sure: null, text: "Dead even so far" };
  const leader: PitchVariant = pa > pb ? "A" : "B";
  const se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  const z = se ? Math.abs(pa - pb) / se : 0;
  if (z >= 1.96) return { leader, sure: 95, text: `${leader} wins (95% sure it's real)` };
  if (z >= 1.645) return { leader, sure: 90, text: `${leader} is ahead (90% sure, keep going)` };
  return { leader, sure: null, text: `${leader} is ahead, but it could still be luck` };
}

export interface DayRow { day: string; sentA: number; sentB: number; opened: number; responded: number }

const dayKey = (x: Date) => x.toISOString().slice(0, 10);

export function byDay(list: Pitched[], days = 14): DayRow[] {
  const rows = new Map<string, DayRow>();
  const row = (k: string) => rows.get(k) ?? rows.set(k, { day: k, sentA: 0, sentB: 0, opened: 0, responded: 0 }).get(k)!;
  for (const l of list) {
    row(dayKey(l.sentAt))[l.variant === "A" ? "sentA" : "sentB"]++;
    if (l.viewedAt) row(dayKey(l.viewedAt)).opened++;
    const r = respondedAt(l);
    if (r) row(dayKey(r)).responded++;
  }
  return [...rows.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, days);
}

export interface CampaignData {
  leads: Pitched[];
  /** null = landing-page DB not configured/unreachable. */
  offers: boolean;
  unmatched: OffersContact[];
  startedAt: Date | null;
  queue: { bot: number; byHand: number; social: number };
}

export async function getCampaign(): Promise<CampaignData> {
  const [pitched, queue] = await Promise.all([
    pitchedLeads(),
    db.execute<{ bot: number; by_hand: number; social: number }>(sql`
      select (select count(*) from leads where status = 'demo_ready')::int as bot,
             (select count(*) from leads where status = 'handoff')::int as by_hand,
             (select count(*) from social_leads where status in ('demo_ready', 'ready'))::int as social`),
  ]);
  const startedAt = pitched.reduce<Date | null>((min, l) => (!min || l.sentAt < min ? l.sentAt : min), null);
  const offers = await offersData(startedAt);
  const { leads, unmatched } = attach(pitched, offers);
  const q = queue[0];
  return { leads, offers: !!offers, unmatched, startedAt, queue: { bot: q?.bot ?? 0, byHand: q?.by_hand ?? 0, social: q?.social ?? 0 } };
}
