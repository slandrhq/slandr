-- 0.9.15: link previews in two lists. The looser list (Reddit, X, Bluesky…) is off
-- until an Admin turns it on; Twitch previews need the Admin's own Twitch app, its
-- secret sealed like the Klipy key.
ALTER TABLE "instance_settings" ADD COLUMN "loose_previews" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "twitch_client_id" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "twitch_client_secret" text;
