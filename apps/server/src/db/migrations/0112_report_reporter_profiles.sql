-- 0.9.18, part six: each reporter's own look at a person reported outside a server (or in one). `profile` is the person's
-- name, picture, About and the time, as they were when this reporter reported them (the picture copied to a key the
-- report owns, so a later change or deletion of the avatar can't take it away); `notes` keeps every note this reporter
-- added, with its time, oldest first; `updated_at` is when they last reported it again. Rows from before keep their one
-- note in `details` and have no profile.
ALTER TABLE "report_reporters" ADD COLUMN "profile" jsonb;
--> statement-breakpoint
ALTER TABLE "report_reporters" ADD COLUMN "notes" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "report_reporters" ADD COLUMN "updated_at" timestamp with time zone;
