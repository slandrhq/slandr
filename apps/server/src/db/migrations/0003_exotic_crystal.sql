CREATE TABLE "instance_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"name" text DEFAULT 'Slandr' NOT NULL,
	"open_registration" boolean DEFAULT false NOT NULL,
	"setup_completed_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "instance_settings_single_row" CHECK ("instance_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "invites" ALTER COLUMN "server_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "role" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
-- The settings row. An instance that already has accounts counts as set up,
-- so it isn't offered to whoever opens the setup screen first.
INSERT INTO "instance_settings" ("id", "setup_completed_at")
SELECT 1, CASE WHEN EXISTS (SELECT 1 FROM "user") THEN now() END
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- On an existing instance the oldest account becomes the Creator.
UPDATE "user" SET "role" = 'creator'
WHERE "id" = (SELECT "id" FROM "user" ORDER BY "created_at", "id" LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM "user" WHERE "role" = 'creator');
