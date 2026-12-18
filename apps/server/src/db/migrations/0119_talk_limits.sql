-- 0.9.18, part seven: voice that a raid can't flood. The instance's ceiling on people talking at once in any one
-- voice channel (null: the machine's own proposal, worked out from its cores), and when deploy/voice.sh size last
-- proposed it and for how many cores; a voice channel's own lower number (2 to 10, null: off); and what a server's
-- new voice channels start with.
ALTER TABLE "instance_settings" ADD COLUMN "call_talking" integer;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_talking_sized_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "call_talking_sized_cores" integer;
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "talk_limit" integer;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "talk_limit_default" integer;
