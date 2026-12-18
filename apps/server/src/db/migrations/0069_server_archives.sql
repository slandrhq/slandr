CREATE TABLE "server_archives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"server_id" uuid,
	"user_id" text NOT NULL,
	"status" text DEFAULT 'working' NOT NULL,
	"include_files" boolean DEFAULT true NOT NULL,
	"progress" jsonb,
	"report" jsonb,
	"file_key" text,
	"size" bigint,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "server_archives" ADD CONSTRAINT "server_archives_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_archives" ADD CONSTRAINT "server_archives_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "server_archives_server_idx" ON "server_archives" USING btree ("server_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "server_archives_user_idx" ON "server_archives" USING btree ("user_id","kind","created_at");