-- The table was never used before 0.3.0; start it empty so the new required columns (0034) apply cleanly.
DELETE FROM "attachments";--> statement-breakpoint
ALTER TABLE "attachments" ALTER COLUMN "message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" DROP COLUMN "url";--> statement-breakpoint
ALTER TABLE "attachments" DROP COLUMN "size";