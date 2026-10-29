import {
  pgTable,
  serial,
  integer,
  text,
  boolean,
  timestamp,
  jsonb,
  real,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  LeadStatus,
  PipelineStage,
  ContactMethod,
  Branding,
  ContactForm,
  JobName,
  JobStatus,
  OutreachStatus,
} from "@/lib/types";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** A search the discovery job runs repeatedly, e.g. "landscaping" in "Austin, TX". */
export const campaigns = pgTable("campaigns", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  niche: text("niche").notNull(),
  location: text("location").notNull(),
  /** Overrides the generated "<niche> in <location>" search text. */
  query: text("query"),
  active: boolean("active").notNull().default(true),
  /** Max new leads the discovery job may add per run. */
  maxLeadsPerRun: integer("max_leads_per_run").notNull().default(20),
  /** Google Places pagination token, so successive runs go deeper. */
  cursor: text("cursor"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  totalFound: integer("total_found").notNull().default(0),
  ...timestamps,
});

export const leads = pgTable(
  "leads",
  {
    id: serial("id").primaryKey(),
    campaignId: integer("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    status: text("status").$type<LeadStatus>().notNull().default("discovered"),
    /** Stage where the lead last failed, when status = 'failed'. */
    failedStage: text("failed_stage").$type<PipelineStage>(),

    // Business
    businessName: text("business_name").notNull(),
    websiteUrl: text("website_url").notNull(),
    /** Normalised hostname without www. One lead per domain. */
    domain: text("domain").notNull(),
    phone: text("phone"),
    address: text("address"),
    niche: text("niche"),
    source: text("source").notNull().default("google_places"),
    externalId: text("external_id"),
    rating: real("rating"),
    reviewCount: integer("review_count"),

    // Phase 1: scrape results
    emails: jsonb("emails").$type<string[]>().notNull().default([]),
    primaryEmail: text("primary_email"),
    contactForm: jsonb("contact_form").$type<ContactForm | null>(),
    branding: jsonb("branding").$type<Branding | null>(),
    scrapedAt: timestamp("scraped_at", { withTimezone: true }),

    // Phase 2: demo website
    demoSlug: text("demo_slug"),
    demoUrl: text("demo_url"),
    builderJobId: text("builder_job_id"),
    demoRequestedAt: timestamp("demo_requested_at", { withTimezone: true }),
    demoReadyAt: timestamp("demo_ready_at", { withTimezone: true }),

    // Phase 3: outreach
    contactMethod: text("contact_method").$type<ContactMethod>(),
    contactedAt: timestamp("contacted_at", { withTimezone: true }),

    // Job bookkeeping
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    /** Jobs skip the lead until this time (retry backoff). */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    /** Set while a job holds the lead; stale locks expire after LOCK_TTL. */
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("leads_domain_idx").on(t.domain),
    index("leads_status_idx").on(t.status),
    index("leads_campaign_idx").on(t.campaignId),
    index("leads_builder_job_idx").on(t.builderJobId),
  ],
);

/** Append-only timeline of everything that happens to a lead. */
export const leadEvents = pgTable(
  "lead_events",
  {
    id: serial("id").primaryKey(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    stage: text("stage").$type<PipelineStage>().notNull(),
    type: text("type").notNull(),
    message: text("message").notNull(),
    fromStatus: text("from_status").$type<LeadStatus>(),
    toStatus: text("to_status").$type<LeadStatus>(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("lead_events_lead_idx").on(t.leadId, t.createdAt)],
);

/** Every message sent (or attempted) to a lead, by form or by email. */
export const outreachMessages = pgTable(
  "outreach_messages",
  {
    id: serial("id").primaryKey(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    channel: text("channel").$type<ContactMethod>().notNull(),
    status: text("status").$type<OutreachStatus>().notNull(),
    recipient: text("recipient"),
    subject: text("subject"),
    body: text("body").notNull(),
    dryRun: boolean("dry_run").notNull().default(false),
    /** Who wrote the copy: the in-house AI, or the settings template (fallback). */
    generatedBy: text("generated_by").$type<"ai" | "template">(),
    providerMessageId: text("provider_message_id"),
    /** Path to the post-submit screenshot for form submissions. */
    screenshotPath: text("screenshot_path"),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("outreach_lead_idx").on(t.leadId)],
);

/** One row per cron/job execution. */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: serial("id").primaryKey(),
    job: text("job").$type<JobName>().notNull(),
    status: text("status").$type<JobStatus>().notNull().default("running"),
    trigger: text("trigger").notNull().default("cron"),
    processed: integer("processed").notNull().default(0),
    succeeded: integer("succeeded").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    message: text("message"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("job_runs_job_idx").on(t.job, t.startedAt)],
);

/** Emails and domains that must never be contacted. */
export const suppressions = pgTable("suppressions", {
  id: serial("id").primaryKey(),
  /** An email address or a bare domain. Stored lowercase. */
  value: text("value").notNull().unique(),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Key/value app settings (sender profile, templates, limits, job toggles). */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type Campaign = typeof campaigns.$inferSelect;
export type NewCampaign = typeof campaigns.$inferInsert;
export type Lead = typeof leads.$inferSelect;
export type NewLead = typeof leads.$inferInsert;
export type LeadEvent = typeof leadEvents.$inferSelect;
export type OutreachMessage = typeof outreachMessages.$inferSelect;
export type JobRun = typeof jobRuns.$inferSelect;
