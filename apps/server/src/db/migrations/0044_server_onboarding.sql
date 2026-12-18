ALTER TABLE "roles" ADD COLUMN "pickable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "onboarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "rules_accepted_version" integer;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "rules_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "onboarding_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "welcome" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "rules" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "rules_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "rules_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "rules_news_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "rules_change_note" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "pick_question" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "start_channel_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Members already in a server never see its onboarding steps, and count as
-- having accepted its rules as they'll first be written.
UPDATE "server_members" SET "onboarded_at" = "joined_at", "rules_accepted_version" = 0;
