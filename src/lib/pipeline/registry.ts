import { runDiscoveryJob } from "@/lib/discovery";
import { runScrapeJob } from "@/lib/scraper";
import { runBuildJob, runBuildPollJob } from "@/lib/builder";
import { runOutreachJob } from "@/lib/outreach";
import type { JobName, JobOptions, JobResult } from "@/lib/types";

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
    schedule: "*/15 * * * *",
    run: runOutreachJob,
  },
};
