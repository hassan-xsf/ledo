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
  SiteAudit,
  JobName,
  JobStatus,
  OutreachStatus,
  SocialStatus,
  SocialPlatform,
  SocialSourceType,
  SocialChannel,
  BioLinkType,
  SocialPost,
  SocialAiVerdict,
  PainSignals,
  SkipReason,
  ReplyCategory,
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
    siteAudit: jsonb("site_audit").$type<SiteAudit | null>(),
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
    /** Who is finishing a handoff lead's form in the extension, so two people don't send it twice. */
    claimedBy: text("claimed_by"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** When the one follow-up email after a real demo view was queued; set once, so it never goes twice. */
    followUpQueuedAt: timestamp("follow_up_queued_at", { withTimezone: true }),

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
    /** The person who sent it by hand (extension); null for the bot. */
    sentBy: text("sent_by"),
    /** A queued email waits until this time (the demo-view follow-up). Null = any run. */
    sendAfter: timestamp("send_after", { withTimezone: true }),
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

// ── Social leads ─────────────────────────────────────────────────────────────

/** A seed search the social-discover job runs, e.g. "DM to order" on Instagram in Lahore. */
export const socialSources = pgTable("social_sources", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").$type<SocialSourceType>().notNull(),
  platform: text("platform").$type<SocialPlatform>().notNull().default("instagram"),
  active: boolean("active").notNull().default(true),
  /** Expected niche, e.g. "women's clothing". The AI checks accounts against it. */
  niche: text("niche"),
  /** ISO country code (PK, AE, US...). Used for Ad Library and search queries. */
  country: text("country"),
  city: text("city"),
  /** Search phrases ("DM to order"), hashtags (without #) or Ad Library keywords. */
  keywords: jsonb("keywords").$type<string[]>().notNull().default([]),
  /** type=accounts: supplier / big niche accounts whose commenters and tags we collect. */
  accounts: jsonb("accounts").$type<string[]>().notNull().default([]),
  maxPerRun: integer("max_per_run").notNull().default(25),
  /** Rotation position through keywords and result pages. */
  cursor: jsonb("cursor").$type<{ index: number; page: number }>().notNull().default({ index: 0, page: 0 }),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastError: text("last_error"),
  totalFound: integer("total_found").notNull().default(0),
  ...timestamps,
});

export const socialLeads = pgTable(
  "social_leads",
  {
    id: serial("id").primaryKey(),
    sourceId: integer("source_id").references(() => socialSources.id, { onDelete: "set null" }),
    platform: text("platform").$type<SocialPlatform>().notNull(),
    /** Instagram username or Facebook page slug/id, lowercase. Unique per platform. */
    handle: text("handle").notNull(),
    status: text("status").$type<SocialStatus>().notNull().default("found"),
    /** How it was found: 'search: "dm to order" lahore', 'lookalike of @x'... */
    foundVia: text("found_via"),
    /** Search result snippet or ad text that surfaced it. */
    seedText: text("seed_text"),

    // Profile (social-enrich)
    displayName: text("display_name"),
    bio: text("bio"),
    category: text("category"),
    followers: integer("followers"),
    following: integer("following"),
    postsCount: integer("posts_count"),
    isBusiness: boolean("is_business"),
    isPrivate: boolean("is_private"),
    profilePicUrl: text("profile_pic_url"),
    externalUrls: jsonb("external_urls").$type<string[]>().notNull().default([]),
    linkType: text("link_type").$type<BioLinkType>(),
    businessEmail: text("business_email"),
    businessPhone: text("business_phone"),
    /** Digits only, country code first. */
    whatsapp: text("whatsapp"),
    /** Linked Facebook Page slug (for Messenger). */
    facebookPage: text("facebook_page"),
    runningAds: boolean("running_ads"),
    lastPostAt: timestamp("last_post_at", { withTimezone: true }),
    posts: jsonb("posts").$type<SocialPost[]>().notNull().default([]),
    related: jsonb("related").$type<string[]>().notNull().default([]),
    enrichedAt: timestamp("enriched_at", { withTimezone: true }),

    // Qualification (social-qualify)
    ai: jsonb("ai").$type<SocialAiVerdict | null>(),
    painScore: integer("pain_score"),
    pain: jsonb("pain").$type<PainSignals | null>(),
    rejectReason: text("reject_reason"),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true }),

    // Demo (social-build)
    demoSlug: text("demo_slug"),
    demoUrl: text("demo_url"),
    demoVideoUrl: text("demo_video_url"),
    builderJobId: text("builder_job_id"),
    demoRequestedAt: timestamp("demo_requested_at", { withTimezone: true }),
    demoReadyAt: timestamp("demo_ready_at", { withTimezone: true }),
    demoViewedAt: timestamp("demo_viewed_at", { withTimezone: true }),

    // Outreach (social-draft + intern)
    channel: text("channel").$type<SocialChannel>(),
    draft: text("draft"),
    draftBy: text("draft_by").$type<"ai" | "template">(),
    /** Intern currently working the row; expires after settings.social.claimMinutes. */
    claimedBy: text("claimed_by"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    contactedAt: timestamp("contacted_at", { withTimezone: true }),
    contactedBy: text("contacted_by"),
    followUpAt: timestamp("follow_up_at", { withTimezone: true }),
    followUps: integer("follow_ups").notNull().default(0),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    replyCategory: text("reply_category").$type<ReplyCategory>(),
    skipReason: text("skip_reason").$type<SkipReason>(),
    skipNote: text("skip_note"),
    /** "due": viewed the demo after being messaged, top of the extension queue with a follow-up draft; "sent": done, never again. */
    viewFollowUp: text("view_follow_up").$type<"due" | "sent">(),

    // Job bookkeeping (same semantics as leads)
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("social_leads_handle_idx").on(t.platform, t.handle),
    index("social_leads_status_idx").on(t.status),
    index("social_leads_source_idx").on(t.sourceId),
    index("social_leads_builder_job_idx").on(t.builderJobId),
    index("social_leads_follow_up_idx").on(t.followUpAt),
  ],
);

export const socialEvents = pgTable(
  "social_events",
  {
    id: serial("id").primaryKey(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => socialLeads.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    message: text("message").notNull(),
    fromStatus: text("from_status").$type<SocialStatus>(),
    toStatus: text("to_status").$type<SocialStatus>(),
    actor: text("actor"),
    data: jsonb("data").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("social_events_lead_idx").on(t.leadId, t.createdAt)],
);

/** Messages the intern sent (direction out, the final edited text) and replies they logged (in). */
export const socialMessages = pgTable(
  "social_messages",
  {
    id: serial("id").primaryKey(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => socialLeads.id, { onDelete: "cascade" }),
    direction: text("direction").$type<"out" | "in">().notNull(),
    kind: text("kind").$type<"initial" | "follow_up" | "reply">().notNull(),
    channel: text("channel").$type<SocialChannel>().notNull(),
    /** Number, page, handle or email it went to. */
    target: text("target"),
    body: text("body").notNull(),
    /** The generated draft before the intern edited it. */
    draft: text("draft"),
    edited: boolean("edited").notNull().default(false),
    generatedBy: text("generated_by").$type<"ai" | "template">(),
    replyCategory: text("reply_category").$type<ReplyCategory>(),
    dryRun: boolean("dry_run").notNull().default(false),
    actor: text("actor"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("social_messages_lead_idx").on(t.leadId), index("social_messages_created_idx").on(t.createdAt)],
);

/** Calls and spend per third-party provider, for budgets and the Providers settings tab. */
export const providerUsage = pgTable(
  "provider_usage",
  {
    id: serial("id").primaryKey(),
    provider: text("provider").notNull(),
    operation: text("operation").notNull(),
    units: integer("units").notNull().default(1),
    costUsd: real("cost_usd").notNull().default(0),
    ok: boolean("ok").notNull().default(true),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("provider_usage_idx").on(t.provider, t.createdAt)],
);

export type Campaign = typeof campaigns.$inferSelect;
export type NewCampaign = typeof campaigns.$inferInsert;
export type Lead = typeof leads.$inferSelect;
export type NewLead = typeof leads.$inferInsert;
export type LeadEvent = typeof leadEvents.$inferSelect;
export type OutreachMessage = typeof outreachMessages.$inferSelect;
export type JobRun = typeof jobRuns.$inferSelect;
export type SocialSource = typeof socialSources.$inferSelect;
export type SocialLead = typeof socialLeads.$inferSelect;
export type NewSocialLead = typeof socialLeads.$inferInsert;
export type SocialMessage = typeof socialMessages.$inferSelect;
