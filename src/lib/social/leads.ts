import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialEvents, socialLeads, type NewSocialLead, type SocialLead } from "@/db/schema";
import { LOCK_TTL_MINUTES, MAX_ATTEMPTS } from "@/lib/pipeline/leads";
import type { SocialPlatform, SocialStatus } from "@/lib/types";

/** Same lifecycle helpers as src/lib/pipeline/leads.ts, for the social_leads table. */

export async function logSocialEvent(
  leadId: number,
  type: string,
  message: string,
  opts: { actor?: string | null; data?: Record<string, unknown> } = {},
) {
  await db.insert(socialEvents).values({ leadId, type, message, actor: opts.actor ?? null, data: opts.data });
}

export async function transitionSocial(
  lead: Pick<SocialLead, "id" | "status">,
  to: SocialStatus,
  opts: { message: string; patch?: Partial<NewSocialLead>; data?: Record<string, unknown>; actor?: string | null },
) {
  await db.transaction(async (tx) => {
    await tx
      .update(socialLeads)
      .set({
        ...opts.patch,
        status: to,
        attempts: 0,
        lastError: to === "failed" ? (opts.patch?.lastError ?? opts.message) : null,
        nextAttemptAt: null,
        lockedAt: null,
      })
      .where(eq(socialLeads.id, lead.id));
    await tx.insert(socialEvents).values({
      leadId: lead.id,
      type: "status_change",
      message: opts.message,
      fromStatus: lead.status,
      toStatus: to,
      actor: opts.actor ?? null,
      data: opts.data,
    });
  });
}

/** Failed attempt: back off 5m, 20m, 80m; after MAX_ATTEMPTS the lead is `failed`. */
export async function recordSocialFailure(lead: Pick<SocialLead, "id" | "status" | "attempts">, error: unknown): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error);
  const attempts = lead.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await transitionSocial(lead, "failed", { message: `Gave up after ${attempts} attempts: ${message}`, patch: { lastError: message } });
    return true;
  }
  const delayMin = 5 * 4 ** (attempts - 1);
  await db
    .update(socialLeads)
    .set({ attempts, lastError: message, lockedAt: null, nextAttemptAt: new Date(Date.now() + delayMin * 60_000) })
    .where(eq(socialLeads.id, lead.id));
  await logSocialEvent(lead.id, "error", `Attempt ${attempts} failed, retrying in ${delayMin}m: ${message}`);
  return false;
}

export async function releaseSocial(ids: number[], retryInMinutes?: number) {
  if (ids.length === 0) return;
  await db
    .update(socialLeads)
    .set({ lockedAt: null, nextAttemptAt: retryInMinutes ? new Date(Date.now() + retryInMinutes * 60_000) : undefined })
    .where(inArray(socialLeads.id, ids));
}

/** Claim due, unlocked leads in `status` (FOR UPDATE SKIP LOCKED). */
export async function claimSocial(status: SocialStatus, limit: number, leadId?: number): Promise<SocialLead[]> {
  const staleBefore = sql`now() - make_interval(mins => ${LOCK_TTL_MINUTES})`;
  const due = leadId
    ? eq(socialLeads.id, leadId)
    : or(isNull(socialLeads.nextAttemptAt), lte(socialLeads.nextAttemptAt, sql`now()`));
  const candidates = db
    .select({ id: socialLeads.id })
    .from(socialLeads)
    .where(and(eq(socialLeads.status, status), due, or(isNull(socialLeads.lockedAt), lte(socialLeads.lockedAt, staleBefore))))
    .orderBy(socialLeads.createdAt)
    .limit(limit)
    .for("update", { skipLocked: true });
  return db.update(socialLeads).set({ lockedAt: sql`now()` }).where(inArray(socialLeads.id, candidates)).returning();
}

/** "@Noor.Threads" / "instagram.com/noor.threads/" -> "noor.threads". Null if not a valid handle. */
export function normalizeHandle(platform: SocialPlatform, raw: string): string | null {
  let v = raw.trim().replace(/^@/, "");
  const fromUrl = /(?:instagram\.com|facebook\.com|fb\.com)\/(?:profile\.php\?id=)?([^/?#&\s]+)/i.exec(v);
  if (fromUrl) v = fromUrl[1];
  v = v.toLowerCase();
  const re = platform === "instagram" ? /^[a-z0-9._]{1,30}$/ : /^[a-z0-9.\-]{3,80}$/;
  return re.test(v) && !/^\.|\.$/.test(v) ? v : null;
}

export function profileUrl(lead: Pick<SocialLead, "platform" | "handle">): string {
  return lead.platform === "instagram" ? `https://www.instagram.com/${lead.handle}/` : `https://www.facebook.com/${lead.handle}`;
}

export interface Seed {
  platform: SocialPlatform;
  handle: string;
  sourceId?: number | null;
  foundVia: string;
  seedText?: string | null;
  /** Follower count seen in a search snippet, for the free pre-filter. */
  followers?: number;
}

/** Insert new seeds, skipping known handles. Returns how many were new. */
export async function insertSeeds(seeds: Seed[]): Promise<number> {
  let inserted = 0;
  for (const s of seeds) {
    const handle = normalizeHandle(s.platform, s.handle);
    if (!handle) continue;
    const [row] = await db
      .insert(socialLeads)
      .values({
        platform: s.platform,
        handle,
        sourceId: s.sourceId ?? null,
        foundVia: s.foundVia.slice(0, 300),
        seedText: s.seedText?.slice(0, 1000) ?? null,
        followers: s.followers ?? null,
      })
      .onConflictDoNothing({ target: [socialLeads.platform, socialLeads.handle] })
      .returning({ id: socialLeads.id });
    if (!row) continue;
    inserted++;
    await logSocialEvent(row.id, "found", `Found @${handle} (${s.foundVia})`);
  }
  return inserted;
}
