CREATE TABLE "provider_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"operation" text NOT NULL,
	"units" integer DEFAULT 1 NOT NULL,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"ok" boolean DEFAULT true NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"lead_id" integer NOT NULL,
	"type" text NOT NULL,
	"message" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_leads" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_id" integer,
	"platform" text NOT NULL,
	"handle" text NOT NULL,
	"status" text DEFAULT 'found' NOT NULL,
	"found_via" text,
	"seed_text" text,
	"display_name" text,
	"bio" text,
	"category" text,
	"followers" integer,
	"following" integer,
	"posts_count" integer,
	"is_business" boolean,
	"is_private" boolean,
	"profile_pic_url" text,
	"external_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"link_type" text,
	"business_email" text,
	"business_phone" text,
	"whatsapp" text,
	"facebook_page" text,
	"running_ads" boolean,
	"last_post_at" timestamp with time zone,
	"posts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"related" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enriched_at" timestamp with time zone,
	"ai" jsonb,
	"pain_score" integer,
	"pain" jsonb,
	"reject_reason" text,
	"qualified_at" timestamp with time zone,
	"demo_slug" text,
	"demo_url" text,
	"demo_video_url" text,
	"builder_job_id" text,
	"demo_requested_at" timestamp with time zone,
	"demo_ready_at" timestamp with time zone,
	"demo_viewed_at" timestamp with time zone,
	"channel" text,
	"draft" text,
	"draft_by" text,
	"claimed_by" text,
	"claimed_at" timestamp with time zone,
	"contacted_at" timestamp with time zone,
	"contacted_by" text,
	"follow_up_at" timestamp with time zone,
	"follow_ups" integer DEFAULT 0 NOT NULL,
	"replied_at" timestamp with time zone,
	"reply_category" text,
	"skip_reason" text,
	"skip_note" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"lead_id" integer NOT NULL,
	"direction" text NOT NULL,
	"kind" text NOT NULL,
	"channel" text NOT NULL,
	"target" text,
	"body" text NOT NULL,
	"draft" text,
	"edited" boolean DEFAULT false NOT NULL,
	"generated_by" text,
	"reply_category" text,
	"dry_run" boolean DEFAULT false NOT NULL,
	"actor" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"platform" text DEFAULT 'instagram' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"niche" text,
	"country" text,
	"city" text,
	"keywords" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"accounts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_per_run" integer DEFAULT 25 NOT NULL,
	"cursor" jsonb DEFAULT '{"index":0,"page":0}'::jsonb NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"total_found" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "social_events" ADD CONSTRAINT "social_events_lead_id_social_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."social_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_leads" ADD CONSTRAINT "social_leads_source_id_social_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."social_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_messages" ADD CONSTRAINT "social_messages_lead_id_social_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."social_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "provider_usage_idx" ON "provider_usage" USING btree ("provider","created_at");--> statement-breakpoint
CREATE INDEX "social_events_lead_idx" ON "social_events" USING btree ("lead_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "social_leads_handle_idx" ON "social_leads" USING btree ("platform","handle");--> statement-breakpoint
CREATE INDEX "social_leads_status_idx" ON "social_leads" USING btree ("status");--> statement-breakpoint
CREATE INDEX "social_leads_source_idx" ON "social_leads" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "social_leads_builder_job_idx" ON "social_leads" USING btree ("builder_job_id");--> statement-breakpoint
CREATE INDEX "social_leads_follow_up_idx" ON "social_leads" USING btree ("follow_up_at");--> statement-breakpoint
CREATE INDEX "social_messages_lead_idx" ON "social_messages" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "social_messages_created_idx" ON "social_messages" USING btree ("created_at");