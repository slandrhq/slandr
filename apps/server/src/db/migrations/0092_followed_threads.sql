-- 0.9.13, Home's "Threads you follow": someone's own messages by an index,
-- so the list of threads they started or replied in starts from those
-- instead of reading every message there is.
CREATE INDEX "messages_author_idx" ON "messages" USING btree ("author_id","parent_id");
