-- 0.9.11: a server's soundboard sounds, and how many a server may keep (48 unless the instance says otherwise).
CREATE TABLE "server_sounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"bytes" integer NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "server_sounds" ADD CONSTRAINT "server_sounds_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_sounds" ADD CONSTRAINT "server_sounds_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "server_sounds_server_idx" ON "server_sounds" USING btree ("server_id","created_at");--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "sound_limit" integer DEFAULT 48 NOT NULL;
