-- 0.9.19: demo servers. A server marked by an instance admin (Instance admin → Servers, Public servers) as one that shows
-- what Slandr does with written conversations, like the showcase's tour: when it was marked (null: an ordinary server),
-- and the channel where a real person answers, which a demo account's card points to (optional; null when unset or
-- when that channel goes). Who marked it is in the audit log (server.demo), not on the row. No server settings route
-- takes either field, so its Master and moderators can't clear them.
ALTER TABLE "servers" ADD COLUMN "demo_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "demo_help_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "servers" ADD CONSTRAINT "servers_demo_help_channel_id_channels_id_fk" FOREIGN KEY ("demo_help_channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;
