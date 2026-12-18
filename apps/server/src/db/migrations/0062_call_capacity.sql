ALTER TABLE "instance_settings" ADD COLUMN "call_people_per_server" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_cameras_per_server" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_screens_per_server" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_people" integer DEFAULT 150 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_cameras" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_screens" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "call_people_limit" integer;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "call_cameras_limit" integer;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "call_screens_limit" integer;