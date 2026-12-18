-- 0.10.0 (F7, S48): one data download being made per person, for real. Two asked for at once both passed the route's
-- read-then-insert check; a unique index on the one being made now answers the second (409). Someone who has more
-- than one being made from before keeps the newest; the others are marked failed, as the hourly sweep marks one a
-- restart cut off, so it can be asked for again.
UPDATE "data_exports" SET "status" = 'failed', "error" = 'The server restarted while making it.'
WHERE "status" = 'making' AND "id" NOT IN (
  SELECT DISTINCT ON ("user_id") "id" FROM "data_exports" WHERE "status" = 'making' ORDER BY "user_id", "created_at" DESC, "id" DESC
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_exports_one_making" ON "data_exports" USING btree ("user_id") WHERE status = 'making';
--> statement-breakpoint
-- (fix round 1) Each server process writes the time on the downloads it's making every 5 minutes; a sweep fails a
-- download being made only when nobody has for an hour, so two processes don't fail each other's. Rows from before
-- have none, and are judged by when they were made, as before.
ALTER TABLE "data_exports" ADD COLUMN IF NOT EXISTS "heartbeat_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "data_exports" ALTER COLUMN "heartbeat_at" SET DEFAULT now();
--> statement-breakpoint
-- A download's size in bytes past 2 GB (a person with many large files) fitted no integer, and failed at the end.
ALTER TABLE "data_exports" ALTER COLUMN "size" TYPE bigint;
--> statement-breakpoint
-- 0.10.0 (F7, W11-10): a forward keeps the name of the person who wrote the forwarded message, shown once their
-- account is gone. When an account is deleted, however it's deleted, its forwards keep no name (the forward shows
-- "Deleted User"). Forwards of accounts deleted before this update keep theirs.
CREATE OR REPLACE FUNCTION message_forwards_forget_author() RETURNS trigger AS $$
BEGIN
  UPDATE "message_forwards" SET "author_name" = '' WHERE "author_id" = OLD."id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "user_forget_forwards" ON "user";
--> statement-breakpoint
CREATE TRIGGER "user_forget_forwards" BEFORE DELETE ON "user" FOR EACH ROW EXECUTE FUNCTION message_forwards_forget_author();
--> statement-breakpoint
-- 0.10.0 (F7, S49): a person's data download reads their reactions, poll votes and page versions a page at a time;
-- these let each page be found by the person instead of reading the whole table (deleting an account finds them by
-- them too).
CREATE INDEX IF NOT EXISTS "message_reactions_user_idx" ON "message_reactions" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "poll_votes_user_idx" ON "poll_votes" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "page_versions_author_idx" ON "page_versions" USING btree ("author_id","created_at") WHERE author_id IS NOT NULL;
