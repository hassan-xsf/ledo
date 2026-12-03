import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { socialLeads, type SocialLead } from "@/db/schema";
import { builderConfigured, demoUrlForSlug, getBuildStatus, requestBuild, statusPollingConfigured } from "@/lib/builder/client";
import { BUILDER_CALLBACK_PATH, nextFreeSlug, takenLeadSlugs, takenSocialSlugs } from "@/lib/builder/request";
import { BUILD_TIMEOUT_MINUTES, BUILDER_DOWN } from "@/lib/builder";
import { env } from "@/lib/env";
import { slugify } from "@/lib/pipeline/leads";
import { syncOfferMode } from "@/lib/pipeline/offer-mode";
import { getSettings } from "@/lib/settings";
import type { JobOptions, JobResult } from "@/lib/types";
import { claimSocial, logSocialEvent, profileUrl, recordSocialFailure, releaseSocial, transitionSocial } from "./leads";
import { sortedPosts } from "./signals";

/**
 * social-build: ask the builder for a store made from the seller's own posts,
 * then poll pending builds (the webhook can finish them sooner).
 *
 * Payload = the website-lead BuildRequest fields plus kind "social_store",
 * products and posts. The webhook comes back to /api/webhooks/builder?kind=social.
 */

const POLL_BATCH = 20;

async function uniqueSocialSlug(lead: SocialLead): Promise<string> {
  if (lead.demoSlug) return lead.demoSlug;
  const base = `${slugify(lead.handle, 24) || `shop-${lead.id}`}-demo`; // Kyne subdomains are max 32 chars
  return nextFreeSlug(base, [...(await takenSocialSlugs(base, lead.id)), ...(await takenLeadSlugs(base))]);
}

export function socialBuildRequest(lead: SocialLead, slug: string) {
  const expectedUrl = demoUrlForSlug(slug);
  return {
    kind: "social_store" as const,
    leadId: lead.id,
    slug,
    subdomain: slug,
    host: new URL(expectedUrl).host,
    expectedUrl,
    businessName: lead.displayName || lead.handle,
    niche: lead.ai?.niche || lead.category || null,
    platform: lead.platform,
    handle: lead.handle,
    profileUrl: profileUrl(lead),
    bio: lead.bio,
    followers: lead.followers,
    market: lead.ai?.market || null,
    language: lead.ai?.language || null,
    contact: {
      whatsapp: lead.whatsapp,
      email: lead.businessEmail,
      phone: lead.businessPhone,
      instagram: lead.platform === "instagram" ? lead.handle : null,
      facebook: lead.platform === "facebook" ? lead.handle : lead.facebookPage,
    },
    products: lead.ai?.products ?? [],
    posts: sortedPosts(lead.posts).map((p) => ({ imageUrl: p.imageUrl, caption: p.caption, url: p.url, timestamp: p.timestamp })),
    branding: { logoUrl: lead.profilePicUrl, title: lead.displayName || lead.handle, description: lead.bio },
    callbackUrl: `${env.APP_URL.replace(/\/+$/, "")}${BUILDER_CALLBACK_PATH}?kind=social`,
    callbackSecretHeader: "x-ledo-secret" as const,
    ...(env.BUILDER_WEBHOOK_SECRET ? { callbackSecret: env.BUILDER_WEBHOOK_SECRET } : {}),
  };
}

export async function runSocialBuildJob(opts: JobOptions = {}): Promise<JobResult> {
  const { social, offer } = await getSettings();
  if (offer.mode === "products") return { processed: 0, succeeded: 0, failed: 0, message: `Products mode: no demos to build (${await syncOfferMode("products")} lead(s) moved to ready)` };
  if (!builderConfigured()) return { processed: 0, succeeded: 0, failed: 0, message: "Builder not configured (set BUILDER_API_URL or BUILDER_MOCK=true)" };
  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };

  const batch = await claimSocial("qualified", opts.limit ?? social.buildBatch, opts.leadId);
  for (const [i, lead] of batch.entries()) {
    result.processed++;
    try {
      const slug = await uniqueSocialSlug(lead);
      const requestedAt = new Date();
      const res = await requestBuild(socialBuildRequest(lead, slug));
      if (res.status === "ready") {
        await transitionSocial(lead, "demo_ready", {
          message: `Store demo ready: ${res.url}`,
          patch: { demoSlug: slug, demoUrl: res.url, builderJobId: res.jobId ?? null, demoRequestedAt: requestedAt, demoReadyAt: new Date() },
        });
      } else {
        await transitionSocial(lead, "building", {
          message: `Store build requested (job ${res.jobId})`,
          patch: { demoSlug: slug, builderJobId: res.jobId, demoRequestedAt: requestedAt },
        });
      }
      result.succeeded++;
    } catch (err) {
      result.failed++;
      const message = err instanceof Error ? err.message : String(err);
      // Builder/AI down isn't the lead's fault: pause the batch an hour without using up attempts (same as web builds).
      if (BUILDER_DOWN.test(message)) {
        await releaseSocial(batch.slice(i).map((l) => l.id), 60);
        await logSocialEvent(lead.id, "retry", `Builder unavailable, retrying in 60m: ${message}`);
        return { ...result, message: `Builder unavailable; social builds paused for an hour (${message.slice(0, 120)})` };
      }
      await recordSocialFailure(lead, err);
    }
  }

  const canPoll = statusPollingConfigured();
  for (const lead of await claimSocial("building", POLL_BATCH, opts.leadId)) {
    result.processed++;
    try {
      const status = canPoll && lead.builderJobId ? await getBuildStatus(lead.builderJobId) : { status: "pending" as const };
      if (status.status === "ready") {
        await markSocialReady(lead, status.url, "poll");
        result.succeeded++;
      } else if (status.status === "failed" || Date.now() - (lead.demoRequestedAt ?? lead.updatedAt).getTime() > BUILD_TIMEOUT_MINUTES * 60_000) {
        await failSocialBuild(lead, status.status === "failed" ? (status.error ?? "Builder reported failure") : `Build timed out after ${BUILD_TIMEOUT_MINUTES}m`);
        result.failed++;
      } else {
        await releaseSocial([lead.id], 2);
      }
    } catch (err) {
      result.failed++;
      await recordSocialFailure(lead, err);
    }
  }
  return { ...result, message: result.processed ? undefined : "Nothing to build" };
}

async function markSocialReady(lead: SocialLead, url: string | undefined, via: string, videoUrl?: string) {
  const demoUrl = url ?? (lead.demoSlug ? demoUrlForSlug(lead.demoSlug) : null);
  if (!demoUrl) throw new Error("Builder reported ready without a URL");
  await transitionSocial(lead, "demo_ready", {
    message: `Store demo ready (${via}): ${demoUrl}`,
    patch: { demoUrl, demoReadyAt: new Date(), ...(videoUrl ? { demoVideoUrl: videoUrl } : {}) },
  });
}

async function failSocialBuild(lead: SocialLead, reason: string) {
  const gaveUp = await recordSocialFailure(lead, reason);
  if (gaveUp) return;
  await db.update(socialLeads).set({ status: "qualified", builderJobId: null }).where(eq(socialLeads.id, lead.id));
  await logSocialEvent(lead.id, "requeued", "Build failed; a new build will be requested after backoff");
}

/** POST /api/webhooks/builder?kind=social. */
export async function handleSocialBuilderCallback(payload: {
  jobId?: string;
  leadId?: number;
  status: "ready" | "failed" | "viewed";
  url?: string;
  videoUrl?: string;
  error?: string;
}): Promise<{ ok: boolean; leadId?: number; message?: string }> {
  const byJob = payload.jobId ? (await db.select().from(socialLeads).where(eq(socialLeads.builderJobId, payload.jobId)).limit(1))[0] : undefined;
  const byId = !byJob && payload.leadId ? (await db.select().from(socialLeads).where(eq(socialLeads.id, payload.leadId)).limit(1))[0] : undefined;
  const lead = byJob ?? byId;
  if (!lead) return { ok: false, message: `No social lead for job ${payload.jobId ?? "-"} / lead ${payload.leadId ?? "-"}` };

  if (payload.status === "viewed") {
    if (!lead.demoViewedAt) {
      await db.update(socialLeads).set({ demoViewedAt: new Date() }).where(eq(socialLeads.id, lead.id));
      await logSocialEvent(lead.id, "demo_viewed", "The seller opened the demo");
    }
    // Opened it after we messaged them: back to the top of the extension queue for one follow-up (viewFollowUp).
    if (lead.status === "contacted" && !lead.viewFollowUp) {
      const [due] = await db
        .update(socialLeads)
        .set({ viewFollowUp: "due" })
        .where(and(eq(socialLeads.id, lead.id), eq(socialLeads.status, "contacted"), isNull(socialLeads.viewFollowUp)))
        .returning({ id: socialLeads.id });
      if (due) await logSocialEvent(lead.id, "view_follow_up_due", "Opened the demo after our message: follow-up is top of the queue");
    }
    return { ok: true, leadId: lead.id, message: "View recorded" };
  }
  if (payload.videoUrl && payload.videoUrl !== lead.demoVideoUrl) {
    await db.update(socialLeads).set({ demoVideoUrl: payload.videoUrl }).where(eq(socialLeads.id, lead.id));
  }
  if (lead.status !== "building" && lead.status !== "qualified") return { ok: true, leadId: lead.id, message: `Ignored: lead is ${lead.status}` };
  if (payload.status === "ready") {
    await markSocialReady(lead, payload.url, "webhook", payload.videoUrl);
    return { ok: true, leadId: lead.id, message: "Marked demo_ready" };
  }
  await failSocialBuild(lead, payload.error ?? "Builder reported the build failed");
  return { ok: true, leadId: lead.id, message: "Failure recorded" };
}
