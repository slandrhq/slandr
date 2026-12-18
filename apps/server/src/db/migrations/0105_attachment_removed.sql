-- 0.9.18: a file removed to make room (Instance admin → Storage's cleanup, lib/storageCleanup.ts). The row stays, so
-- its message keeps "File removed to make room" with the name and size it had; its files go, and their keys with them
-- (a key that names nothing would be a reference for the orphan sweep to trust).
ALTER TABLE "attachments" ADD COLUMN "removed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "removed_reason" text;
--> statement-breakpoint
ALTER TABLE "attachments" ALTER COLUMN "storage_key" DROP NOT NULL;
--> statement-breakpoint
-- The cleanup's question: a message's files older than N, still here, oldest first
CREATE INDEX "attachments_kept_created_idx" ON "attachments" USING btree ("created_at") WHERE "removed_at" IS NULL AND "message_id" IS NOT NULL;
