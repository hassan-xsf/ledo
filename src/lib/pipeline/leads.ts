import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { leadEvents, leads, suppressions, type Lead } from "@/db/schema";
import type { JobOptions, JobResult, LeadStatus, PipelineStage } from "@/lib/types";

/** A lock older than this is treated as abandoned (crashed worker). */
export const LOCK_TTL_MINUTES = 15;
/** Attempts per stage before a lead is marked failed (retryFailedLeads brings it back later). */
export const MAX_ATTEMPTS = 3;
/** Outreach order for leads without a site audit: about one minor issue's worth. */
const UNAUDITED_SCORE = 15;

/** Record a timeline event without changing status. */
export async function logEvent(
  leadId: number,
  stage: PipelineStage,
  type: string,
  message: string,
  data?: Record<string, unknown>,
) {
  await db.insert(leadEvents).values({ leadId, stage, type, message, data });
}

/**
 * Move a lead to a new status, apply field updates, clear the lock and retry
 * counters, and record the transition on its timeline. Use this for every
 * status change so the history stays complete.
 */
export async function transitionLead(
  lead: Pick<Lead, "id" | "status">,
  to: LeadStatus,
  opts: {
    stage: PipelineStage;
    message: string;
    patch?: Partial<typeof leads.$inferInsert>;
    data?: Record<string, unknown>;
  },
) {
  await db.transaction(async (tx) => {
    await tx
      .update(leads)
      .set({
        ...opts.patch,
        status: to,
        failedStage: to === "failed" ? opts.stage : null,
        attempts: 0,
        lastError: to === "failed" || to === "handoff" ? (opts.patch?.lastError ?? opts.message) : null,
        nextAttemptAt: null,
        lockedAt: null,
      })
      .where(eq(leads.id, lead.id));
    await tx.insert(leadEvents).values({
      leadId: lead.id,
      stage: opts.stage,
      type: "status_change",
      message: opts.message,
      fromStatus: lead.status,
      toStatus: to,
      data: opts.data,
    });
  });
}

/**
 * Record a failed attempt. Keeps the status and backs off exponentially
 * (5m, 20m, 80m…). After MAX_ATTEMPTS the lead moves to `failed`.
 * Returns true if the lead was marked failed.
 */
export async function recordFailure(
  lead: Pick<Lead, "id" | "status" | "attempts">,
  stage: PipelineStage,
  error: unknown,
): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error);
  const attempts = lead.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await transitionLead(lead, "failed", {
      stage,
      message: `Gave up after ${attempts} attempts: ${message}`,
      patch: { lastError: message },
    });
    return true;
  }
  const delayMin = 5 * 4 ** (attempts - 1);
  await db
    .update(leads)
    .set({
      attempts,
      lastError: message,
      lockedAt: null,
      nextAttemptAt: new Date(Date.now() + delayMin * 60_000),
    })
    .where(eq(leads.id, lead.id));
  await logEvent(lead.id, stage, "error", `Attempt ${attempts} failed, retrying in ${delayMin}m: ${message}`);
  return false;
}

/** Status a failed lead goes back to so its stage runs again. */
const RETRY_FROM: Record<PipelineStage, LeadStatus> = {
  discovery: "discovered",
  scrape: "discovered",
  build: "qualified",
  outreach: "demo_ready",
  manual: "demo_ready",
};

/**
 * Failed is never final: put failed leads back on their stage after a cool-off of 1, 2, 4, then 7 days
 * (doubling per earlier retry, counted from the timeline). Outreach leads without a demo go back to build.
 */
export async function retryFailedLeads(opts: JobOptions = {}): Promise<JobResult> {
  const retries = sql`(select count(*) from ${leadEvents} e where e.lead_id = ${leads.id} and e.from_status = 'failed')`;
  const due = await db
    .select()
    .from(leads)
    .where(
      and(
        eq(leads.status, "failed"),
        opts.leadId ? eq(leads.id, opts.leadId) : sql`${leads.updatedAt} < now() - least(7, power(2, ${retries})) * interval '1 day'`,
      ),
    )
    .orderBy(leads.updatedAt)
    .limit(opts.limit ?? 200);
  for (const lead of due) {
    const stage = lead.failedStage ?? "scrape";
    const to = RETRY_FROM[stage] === "demo_ready" && !lead.demoUrl ? "qualified" : RETRY_FROM[stage];
    await transitionLead(lead, to, { stage, message: `Retrying after failure: ${lead.lastError ?? "unknown"}` });
  }
  return { processed: due.length, succeeded: due.length, failed: 0, message: due.length ? undefined : "No failed leads due for a retry" };
}

/** Release a lock without changing anything else (e.g. nothing to do yet). */
export async function releaseLead(leadId: number, retryInMinutes?: number) {
  await db
    .update(leads)
    .set({
      lockedAt: null,
      nextAttemptAt: retryInMinutes ? new Date(Date.now() + retryInMinutes * 60_000) : undefined,
    })
    .where(eq(leads.id, leadId));
}

/**
 * Atomically claim up to `limit` leads in `status` that are due and unlocked.
 * Safe to call from several workers at once (FOR UPDATE SKIP LOCKED).
 * Pass `leadId` to claim one specific lead regardless of backoff.
 */
export async function claimLeads(status: LeadStatus, limit: number, leadId?: number): Promise<Lead[]> {
  const staleBefore = sql`now() - make_interval(mins => ${LOCK_TTL_MINUTES})`;
  const due = leadId
    ? eq(leads.id, leadId)
    : or(isNull(leads.nextAttemptAt), lte(leads.nextAttemptAt, sql`now()`));

  const candidates = db
    .select({ id: leads.id })
    .from(leads)
    .where(
      and(
        eq(leads.status, status),
        due,
        or(isNull(leads.lockedAt), lte(leads.lockedAt, staleBefore)),
      ),
    )
    // Outreach: form leads first, or email-only leads waiting on a send slot fill every batch and forms never go out.
    // Then the weakest sites; unaudited leads count as UNAUDITED_SCORE, ahead of sites we checked and found fine.
    .orderBy(
      ...(status === "demo_ready"
        ? [sql`${leads.contactForm} is null`, sql`coalesce((${leads.siteAudit}->>'score')::numeric, ${sql.raw(String(UNAUDITED_SCORE))}) desc`]
        : []),
      leads.createdAt,
    )
    .limit(limit)
    .for("update", { skipLocked: true });

  return db
    .update(leads)
    .set({ lockedAt: sql`now()` })
    .where(inArray(leads.id, candidates))
    .returning();
}

/** True if the email, or its domain, or the given site domain is on the suppression list. */
export async function isSuppressed(values: (string | null | undefined)[]): Promise<boolean> {
  const keys = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    const lower = v.toLowerCase().trim();
    keys.add(lower);
    const at = lower.lastIndexOf("@");
    if (at >= 0) keys.add(lower.slice(at + 1));
  }
  if (keys.size === 0) return false;
  const hit = await db
    .select({ id: suppressions.id })
    .from(suppressions)
    .where(inArray(suppressions.value, [...keys]))
    .limit(1);
  return hit.length > 0;
}

/** "https://www.Foo.com/bar" -> "foo.com". Returns null for unusable URLs. */
export function normalizeDomain(url: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** "Sophora Landscape & Design, LLC" -> "sophora-landscape-design" */
export function slugify(input: string, maxLength = 40): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(llc|inc|ltd|co|corp|company|pllc)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}
