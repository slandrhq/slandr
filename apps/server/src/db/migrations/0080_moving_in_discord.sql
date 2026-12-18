ALTER TABLE "servers" ADD COLUMN "discord_guild_id" text;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "discord_role_id" text;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "discord_channel_id" text;--> statement-breakpoint
ALTER TABLE "server_archives" ADD COLUMN "source" text DEFAULT 'archive' NOT NULL;--> statement-breakpoint
ALTER TABLE "server_archives" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "server_archives" ADD COLUMN "source_secret" text;--> statement-breakpoint
CREATE INDEX "servers_discord_guild_idx" ON "servers" USING btree ("discord_guild_id");
