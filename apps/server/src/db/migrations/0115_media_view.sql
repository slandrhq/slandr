-- 0.9.18, part eight (8b): the Media view. When each attachment's message was sent, kept beside it so the view reads
-- the newest pictures straight from an index over the pictures alone, without walking every message on the instance:
-- filled in for what was sent before, set as each message goes out from now on. And how each person shows it,
-- 'masonry' or 'grid', across servers.
ALTER TABLE "attachments" ADD COLUMN "sent_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "attachments" SET "sent_at" = m."created_at" FROM "messages" m WHERE m."id" = "attachments"."message_id";
--> statement-breakpoint
CREATE INDEX "attachments_media_idx" ON "attachments" ("sent_at" DESC, "created_at", "id") WHERE "sent_at" IS NOT NULL AND "width" IS NOT NULL AND "removed_at" IS NULL AND "page_id" IS NULL AND "encrypted" = false;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "media_view" text DEFAULT 'masonry' NOT NULL;
