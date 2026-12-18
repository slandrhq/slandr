ALTER TABLE "user" ALTER COLUMN "notify_sound" SET DEFAULT false;--> statement-breakpoint
-- Notifications start off. The sound switch only just arrived, so nobody has
-- chosen it yet: turn it off for existing accounts too.
UPDATE "user" SET "notify_sound" = false;
