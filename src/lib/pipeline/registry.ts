import { runDiscoveryJob } from "@/lib/discovery";
import { runScrapeJob } from "@/lib/scraper";
import { runBuildJob, runBuildPollJob } from "@/lib/builder";
import { runInboxJob } from "@/lib/inbox";
import { runOutreachJob } from "@/lib/outreach";
import { runSocialBuildJob } from "@/lib/social/build";
import { runSocialDiscoverJob } from "@/lib/social/discover";
import { runSocialDraftJob } from "@/lib/social/draft";
import { runSocialEnrichJob } from "@/lib/social/enrich";
import { runSocialQualifyJob } from "@/lib/social/qualify";
import type { JobName, JobOptions, JobResult } from "@/lib/types";
import { retryFailedLeads } from "./leads";
import { runWatchJob } from "./watch";

export interface JobDefinition {
  name: JobName;
  label: string;
  description: string;
  /** Default cron expression used by the worker (node-cron syntax). */
  schedule: string;
  run: (opts: JobOptions) => Promise<JobResult>;
}

export const JOBS: Record<JobName, JobDefinition> = {
  discover: {
    name: "discover",
    label: "Discover",
    description: "Phase 1a: search active campaigns for new businesses with websites.",
    schedule: "0 */6 * * *",
    run: runDiscoveryJob,
  },
  scrape: {
    name: "scrape",
    label: "Scrape",
    description: "Phase 1b: crawl discovered sites for emails, contact forms and branding.",
    schedule: "*/10 * * * *",
    run: runScrapeJob,
  },
  build: {
    name: "build",
    label: "Build demo",
    description: "Phase 2: send qualified leads to the website builder.",
    schedule: "*/5 * * * *",
    run: runBuildJob,
  },
  "build-poll": {
    name: "build-poll",
    label: "Check builds",
    description: "Phase 2: check pending builds for their demo URL.",
    schedule: "*/2 * * * *",
    run: runBuildPollJob,
  },
  outreach: {
    name: "outreach",
    label: "Outreach",
    description: "Phase 3: submit the contact form, or fall back to email.",
    // Off the :00/:05 tick that scrape, build and the social jobs share: Chromium needs the 1 vCPU to itself.
    schedule: "2-59/5 * * * *",
    run: runOutreachJob,
  },
  "social-discover": {
    name: "social-discover",
    label: "Social: discover",
    description: "Find Instagram / Facebook sellers from the social sources (search, hashtags, Ad Library, accounts).",
    schedule: "15 */3 * * *",
    run: runSocialDiscoverJob,
  },
  "social-enrich": {
    name: "social-enrich",
    label: "Social: enrich",
    description: "Fetch public profiles: followers, bio links, WhatsApp, recent posts and comments.",
    schedule: "*/20 * * * *",
    run: runSocialEnrichJob,
  },
  "social-qualify": {
    name: "social-qualify",
    label: "Social: qualify",
    description: "Rules, pain score and the AI pass. Keeps real sellers with no website and buyers asking.",
    schedule: "*/10 * * * *",
    run: runSocialQualifyJob,
  },
  "social-build": {
    name: "social-build",
    label: "Social: build store",
    description: "Request a store demo built from the seller's posts, and check pending builds.",
    schedule: "*/5 * * * *",
    run: runSocialBuildJob,
  },
  "social-draft": {
    name: "social-draft",
    label: "Social: draft",
    description: "Pick the channel (WhatsApp, Messenger, DM) and write the message for the intern queue.",
    schedule: "*/5 * * * *",
    run: runSocialDraftJob,
  },
  "retry-failed": {
    name: "retry-failed",
    label: "Retry failed",
    description: "Put failed leads back on their stage after a cool-off (1, 2, 4, then every 7 days). Failed is never final.",
    schedule: "20 * * * *",
    run: retryFailedLeads,
  },
  inbox: {
    name: "inbox",
    label: "Inbox",
    description: "Read every outreach Gmail (MAILBOXES) over IMAP: replies move leads to replied, bounces drop the address.",
    schedule: "*/10 * * * *",
    run: runInboxJob,
  },
  watch: {
    name: "watch",
    label: "Watch",
    description: "hNotis when sending starts (9:00 Eastern) and a summary when it ends (17:00 Pacific). Stalls are only logged.",
    // Off the :00/:05 minutes, where most jobs start.
    schedule: "7-59/15 * * * *",
    run: runWatchJob,
  },
};

/** Jobs that only matter when demo sites are built (Settings → Offer = websites). Hidden in products mode, where they no-op. */
export const DEMO_JOBS: readonly JobName[] = ["build", "build-poll", "social-build"];

/** "build-poll" -> "CRON_BUILD_POLL_SCHEDULE" */
export function scheduleEnvKey(job: JobName): string {
  return `CRON_${job.toUpperCase().replace(/-/g, "_")}_SCHEDULE`;
}

/** Schedule in use: Settings → Schedules, then the CRON_<JOB>_SCHEDULE env var, then the default above. */
export function effectiveSchedule(job: JobName, saved?: Partial<Record<JobName, string>>): string {
  return saved?.[job]?.trim() || process.env[scheduleEnvKey(job)]?.trim() || JOBS[job].schedule;
}
