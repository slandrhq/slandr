-- 0.9.14, Home's cards: an account's order of them and the ones it pushed away
-- (JSON, null for Slandr's order), and the Admin's check for a newer Slandr
-- (off by default), with the newest version its last answer named.
ALTER TABLE "user" ADD COLUMN "home_cards" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "version_check" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "latest_version" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "version_checked_at" timestamp with time zone;
