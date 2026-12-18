-- 0.9.21: bans for good reviewed every year. A server's ban for good, the instance's for abuse and a deleted account's
-- kept ban come up for review twelve months after they were made or last kept (review_due_at): kept with a reason
-- (kept_at, kept_reason, kept_by_id, on the row itself, since the audit log's entries go after two years) for another
-- twelve months, or lifted. Unreviewed 30 days after it was due, a live account's ban stays but what it keeps to spot a
-- new account of theirs is deleted (signals_dropped_at; it isn't reviewed again), and a deleted account's goes. A timed
-- ban has no review. Bans already a year old come due today, the day this release is taken, with the usual 30 days.
ALTER TABLE "server_bans" ADD COLUMN "review_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_bans" ADD COLUMN "kept_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_bans" ADD COLUMN "kept_reason" text;--> statement-breakpoint
ALTER TABLE "server_bans" ADD COLUMN "kept_by_id" text;--> statement-breakpoint
ALTER TABLE "server_bans" ADD COLUMN "signals_dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_bans" ADD CONSTRAINT "server_bans_kept_by_id_user_id_fk" FOREIGN KEY ("kept_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "instance_bans" ADD COLUMN "review_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_bans" ADD COLUMN "kept_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_bans" ADD COLUMN "kept_reason" text;--> statement-breakpoint
ALTER TABLE "instance_bans" ADD COLUMN "kept_by_id" text;--> statement-breakpoint
ALTER TABLE "instance_bans" ADD COLUMN "signals_dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_bans" ADD CONSTRAINT "instance_bans_kept_by_id_user_id_fk" FOREIGN KEY ("kept_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD COLUMN "review_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD COLUMN "kept_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD COLUMN "kept_reason" text;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD COLUMN "kept_by_id" text;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD COLUMN "signals_dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD CONSTRAINT "kept_bans_kept_by_id_user_id_fk" FOREIGN KEY ("kept_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
UPDATE "server_bans" SET "review_due_at" = greatest("created_at" + interval '12 months', now()) WHERE "expires_at" IS NULL;--> statement-breakpoint
UPDATE "instance_bans" SET "review_due_at" = greatest("created_at" + interval '12 months', now());--> statement-breakpoint
UPDATE "kept_bans" SET "review_due_at" = greatest("banned_at" + interval '12 months', now()) WHERE "expires_at" IS NULL;--> statement-breakpoint
CREATE INDEX "server_bans_review_idx" ON "server_bans" ("review_due_at") WHERE "review_due_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "kept_bans_review_idx" ON "kept_bans" ("review_due_at") WHERE "review_due_at" IS NOT NULL;
