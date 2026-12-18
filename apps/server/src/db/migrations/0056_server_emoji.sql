CREATE TABLE "server_emoji" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"animated" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "emoji_limit" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "gif_limit" integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "klipy_key" text;--> statement-breakpoint
ALTER TABLE "server_emoji" ADD CONSTRAINT "server_emoji_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_emoji" ADD CONSTRAINT "server_emoji_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "server_emoji_name_idx" ON "server_emoji" USING btree ("server_id","name");