ALTER TABLE "instance_settings" ADD COLUMN "voice_quality" text DEFAULT '48k' NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "voice_quality_limit" text;