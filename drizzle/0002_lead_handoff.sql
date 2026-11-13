ALTER TABLE "leads" ADD COLUMN "claimed_by" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outreach_messages" ADD COLUMN "sent_by" text;