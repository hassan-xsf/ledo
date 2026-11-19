ALTER TABLE "leads" ADD COLUMN "follow_up_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outreach_messages" ADD COLUMN "send_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "social_leads" ADD COLUMN "view_follow_up" text;