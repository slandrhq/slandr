ALTER TABLE "instance_settings" ADD COLUMN "screen_shares_per_channel" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Video (1 << 20) for every @everyone role that can already speak: on by
-- default, like Speak.
UPDATE "roles" SET "permissions" = "permissions" | 1048576 WHERE "name" = '@everyone' AND "position" = 0 AND "permissions" & 128 <> 0;
