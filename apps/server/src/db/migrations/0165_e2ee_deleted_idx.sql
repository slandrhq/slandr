-- 0.10.0 (E3-5 fix round 1, C5): the deleted encrypted messages of each conversation in the history's order, with their
-- authors, for GET /api/dms/:channelId/deleted, which counts them between two of a conversation's messages (at most 1,000
-- a range). Only rows that are deleted and encrypted are in it; `author_id` rides in it (INCLUDE) so the count reads the
-- index alone. (Drizzle's schema can't say INCLUDE: db/schema/messages.ts names the same index without it.)
CREATE INDEX IF NOT EXISTS "messages_e2ee_deleted_idx" ON "messages" USING btree ("channel_id","created_at","id") INCLUDE ("author_id") WHERE deleted_at is not null and e2ee_epoch is not null;
