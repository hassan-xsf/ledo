import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { leads, type Lead } from "@/db/schema";
import { claimLeads, isSuppressed, logEvent, recordFailure, releaseLead, transitionLead } from "@/lib/pipeline/leads";
import { syncOfferMode } from "@/lib/pipeline/offer-mode";
import { getSettings } from "@/lib/settings";
import type { JobOptions, JobResult } from "@/lib/types";
import {
  builderConfigured,
  demoUrlForSlug,
  getBuildStatus,
  requestBuild,
  statusPollingConfigured,
} from "./client";
import { buildRequestForLead, uniqueDemoSlug } from "./request";

export type { BuildRequest, BuildResponse, BuildStatusResponse } from "./client";
export { requestBuild, getBuildStatus, parseBuilderResponse } from "./client";

/** A build still pending after this long is treated as failed. */
export const BUILD_TIMEOUT_MINUTES = 60;
/** How long to wait between status polls of a pending build. */
const POLL_RETRY_MINUTES = 2;
const POLL_BATCH = 20;
/** The builder (or its AI router) is down, overloaded or out of quota: every lead would fail the same way. */
export const BUILDER_DOWN =/all providers unavailable|AI HTTP (429|5\d\d)|Builder API (unreachable|429|5\d\d)/i;
/** One slow build; the lead itself may be fine. */
const BUILD_TIMEOUT = /Builder API timed out/i;

const empty = (message: string): JobResult => ({ processed: 0, succeeded: 0, failed: 0, message });

/** Captcha forms go to a person (Forms tab). While this many already wait there, a captcha lead's demo isn't built yet. */
export const HANDOFF_BACKLOG = 50;

/** Phase 2: send qualified leads to the website builder. */
export async function runBuildJob(opts: JobOptions = {}): Promise<JobResult> {
  const { limits, offer } = await getSettings();
  if (offer.mode === "products") return empty(`Products mode: no demos to build (${await syncOfferMode("products")} lead(s) moved to ready)`);
  if (!builderConfigured()) return empty("Builder not configured (set BUILDER_API_URL or BUILDER_MOCK=true)");

  const batch = await claimLeads("qualified", opts.limit ?? limits.buildBatch, opts.leadId);
  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  // Just in time: no builder quota on demos nobody will get to send for weeks.
  const [{ n: handoffs }] = batch.some((l) => l.contactForm?.hasCaptcha) ? await db.select({ n: count() }).from(leads).where(eq(leads.status, "handoff")) : [{ n: 0 }];

  for (const [i, lead] of batch.entries()) {
    result.processed++;
    try {
      if (await isSuppressed([...lead.emails, lead.primaryEmail, lead.domain])) {
        await transitionLead(lead, "suppressed", { stage: "build", message: "On the suppression list; skipped build" });
        continue;
      }
      if (!opts.leadId && lead.contactForm?.hasCaptcha && handoffs >= HANDOFF_BACKLOG) {
        await releaseLead(lead.id, 12 * 60);
        continue;
      }
      if (!limits.useEmail && !lead.contactForm) {
        await transitionLead(lead, "disqualified", { stage: "build", message: "Email only, no contact form (email is off: Settings → Limits); no demo" });
        continue;
      }
      // A person running one lead by hand overrides the filter.
      const score = lead.siteAudit?.score;
      if (!opts.leadId && limits.minSiteScore > 0 && score != null && score < limits.minSiteScore) {
        await transitionLead(lead, "disqualified", {
          stage: "build",
          message: `Site audit scored ${score}, below the minimum of ${limits.minSiteScore}: the current site looks fine, so no demo`,
          data: { siteScore: score, minSiteScore: limits.minSiteScore },
        });
        continue;
      }
      await buildLead(lead);
      result.succeeded++;
    } catch (err) {
      result.failed++;
      const message = err instanceof Error ? err.message : String(err);
      // Temporary trouble isn't the lead's fault: retry later without using up its attempts, so it never gives up on it.
      if (BUILDER_DOWN.test(message)) {
        for (const l of batch.slice(i)) await releaseLead(l.id, 60);
        await logEvent(lead.id, "build", "retry", `Builder unavailable, retrying in 60m: ${message}`);
        return { ...result, message: `Builder unavailable; builds paused for an hour (${message.slice(0, 120)})` };
      }
      if (BUILD_TIMEOUT.test(message)) {
        // ponytail: a lead that always times out retries hourly forever; cap it if that ever shows up in the logs.
        await releaseLead(lead.id, 60);
        await logEvent(lead.id, "build", "retry", `Build timed out, retrying in 60m: ${message}`);
        continue;
      }
      await recordFailure(lead, "build", err);
    }
  }
  return { ...result, message: batch.length ? undefined : "No qualified leads due" };
}

async function buildLead(lead: Lead) {
  const slug = await uniqueDemoSlug(lead);
  const requestedAt = new Date();
  const res = await requestBuild(buildRequestForLead(lead, slug));

  if (res.status === "ready") {
    await transitionLead(lead, "demo_ready", {
      stage: "build",
      message: `Demo ready: ${res.url}`,
      patch: {
        demoSlug: slug,
        demoUrl: res.url,
        builderJobId: res.jobId ?? null,
        demoRequestedAt: requestedAt,
        demoReadyAt: new Date(),
      },
      data: { url: res.url, jobId: res.jobId },
    });
  } else {
    await transitionLead(lead, "building", {
      stage: "build",
      message: `Build requested (job ${res.jobId})`,
      patch: { demoSlug: slug, builderJobId: res.jobId, demoRequestedAt: requestedAt },
      data: { jobId: res.jobId, slug },
    });
  }
}

/** Phase 2: check pending builds for their demo URL. */
export async function runBuildPollJob(opts: JobOptions = {}): Promise<JobResult> {
  if ((await getSettings()).offer.mode === "products") return empty("Products mode: no demos to build");
  const canPoll = statusPollingConfigured();
  const batch = await claimLeads("building", opts.limit ?? POLL_BATCH, opts.leadId);
  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };

  for (const lead of batch) {
    result.processed++;
    try {
      // Without a status URL we rely on the webhook and only enforce the timeout here.
      const status = canPoll && lead.builderJobId ? await getBuildStatus(lead.builderJobId) : { status: "pending" as const };

      if (status.status === "ready") {
        await markReady(lead, status.url, "poll");
        result.succeeded++;
      } else if (status.status === "failed") {
        await failBuild(lead, status.error ?? "Builder reported the build failed");
        result.failed++;
      } else if (isTimedOut(lead)) {
        await failBuild(lead, `Build timed out after ${BUILD_TIMEOUT_MINUTES} minutes`);
        result.failed++;
      } else {
        await releaseLead(lead.id, POLL_RETRY_MINUTES);
      }
    } catch (err) {
      // Transport error talking to the builder: retry the poll with backoff.
      result.failed++;
      await recordFailure(lead, "build", err);
    }
  }

  const message = batch.length ? (canPoll ? undefined : "Status URL not configured; waiting for webhooks") : "No pending builds";
  return { ...result, message };
}

function isTimedOut(lead: Lead): boolean {
  const since = lead.demoRequestedAt ?? lead.updatedAt;
  return Date.now() - since.getTime() > BUILD_TIMEOUT_MINUTES * 60_000;
}

/** Move a lead to demo_ready. Falls back to the expected URL if the builder sent none. */
async function markReady(lead: Lead, url: string | undefined, via: "poll" | "webhook", jobId?: string) {
  const demoUrl = url ?? (lead.demoSlug ? demoUrlForSlug(lead.demoSlug) : null);
  if (!demoUrl) throw new Error("Builder reported ready without a URL and the lead has no slug");
  const builderJobId = lead.builderJobId ?? jobId ?? null;
  await transitionLead(lead, "demo_ready", {
    stage: "build",
    message: `Demo ready (${via}): ${demoUrl}`,
    patch: { demoUrl, demoReadyAt: new Date(), builderJobId },
    data: { url: demoUrl, jobId: builderJobId, via },
  });
}

/**
 * The builder gave up on this build. Counts as a failed attempt; unless that
 * was the last attempt, the lead goes back to `qualified` so the next build
 * run requests a fresh build (re-polling a dead job would never succeed).
 */
async function failBuild(lead: Lead, reason: string) {
  const gaveUp = await recordFailure(lead, "build", reason);
  if (gaveUp || lead.status !== "building") return;
  await db.update(leads).set({ status: "qualified", builderJobId: null }).where(eq(leads.id, lead.id));
  await logEvent(lead.id, "build", "requeued", "Build failed; will request a new build after backoff", {
    previousJobId: lead.builderJobId,
  });
}

/** Called by POST /api/webhooks/builder when the builder pushes a result. */
export async function handleBuilderCallback(payload: {
  jobId?: string;
  leadId?: number;
  status: "ready" | "failed";
  url?: string;
  error?: string;
}): Promise<{ ok: boolean; leadId?: number; message?: string }> {
  const lead = await findLeadForCallback(payload.jobId, payload.leadId);
  if (!lead) return { ok: false, message: `No lead for job ${payload.jobId ?? "-"} / lead ${payload.leadId ?? "-"}` };
  const leadId = lead.id;

  if (payload.status === "ready") {
    if (lead.status === "demo_ready") {
      if (!payload.url || payload.url === lead.demoUrl) return { ok: true, leadId, message: "Already ready" };
      await db.update(leads).set({ demoUrl: payload.url }).where(eq(leads.id, leadId));
      await logEvent(leadId, "build", "demo_url_updated", `Builder updated the demo URL to ${payload.url}`, {
        from: lead.demoUrl,
        to: payload.url,
      });
      return { ok: true, leadId, message: "Demo URL updated" };
    }
    if (lead.status !== "building" && lead.status !== "qualified") {
      const same = !payload.url || payload.url === lead.demoUrl;
      return { ok: true, leadId, message: same ? "Already ready" : `Ignored: lead is ${lead.status}` };
    }
    await markReady(lead, payload.url, "webhook", payload.jobId);
    return { ok: true, leadId, message: "Marked demo_ready" };
  }

  // status === "failed"
  if (lead.status !== "building" && lead.status !== "qualified") {
    return { ok: true, leadId, message: `Ignored failure: lead is ${lead.status}` };
  }
  await failBuild(lead, payload.error ?? "Builder reported the build failed");
  return { ok: true, leadId, message: "Failure recorded" };
}

async function findLeadForCallback(jobId?: string, leadId?: number): Promise<Lead | undefined> {
  if (jobId) {
    const [byJob] = await db.select().from(leads).where(eq(leads.builderJobId, jobId)).limit(1);
    if (byJob) return byJob;
  }
  if (leadId && Number.isInteger(leadId)) {
    const [byId] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
    // A job id that names a different build is stale; don't apply it to this lead.
    if (byId && (!jobId || !byId.builderJobId || byId.builderJobId === jobId)) return byId;
  }
  return undefined;
}
