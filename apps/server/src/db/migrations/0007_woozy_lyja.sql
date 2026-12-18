ALTER TABLE "user" ADD COLUMN "server_slots" integer;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "default_server_slots" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "grants_host" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Users can't own servers any more. Anyone who already owns some becomes a
-- Host with at least enough slots for what they have (NULL = the default).
UPDATE "user" u
SET "role" = 'host',
    "server_slots" = CASE WHEN o.owned > 1 THEN o.owned END
FROM (SELECT "owner_id", count(*)::int AS owned FROM "servers" GROUP BY "owner_id") o
WHERE o."owner_id" = u."id" AND u."role" = 'user';
