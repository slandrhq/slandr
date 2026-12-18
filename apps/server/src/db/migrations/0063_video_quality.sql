ALTER TABLE "instance_settings" ADD COLUMN "camera_quality" text DEFAULT '720p' NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "screen_quality" text DEFAULT '1080p30' NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "camera_quality_limit" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "screen_quality_limit" text;