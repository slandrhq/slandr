ALTER TABLE "user" ADD COLUMN "about_accepted_version" integer;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "about_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "about" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "about_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "about_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "about_news_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "about_news_by" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "about_change_note" text;--> statement-breakpoint
-- Everyone already here counts as having accepted the page as it will first
-- be written; only a change an editor marks as mattering asks them again.
UPDATE "user" SET "about_accepted_version" = 0;--> statement-breakpoint
-- Edit the About page (1 << 16) for the seeded Admin role.
UPDATE "instance_roles" SET "permissions" = "permissions" | 65536 WHERE "builtin" = 'admin';
