CREATE TABLE "setting_locks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid,
	"key" text NOT NULL,
	"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text,
	"locked_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "setting_locks" ADD CONSTRAINT "setting_locks_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "setting_locks" ADD CONSTRAINT "setting_locks_locked_by_user_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "setting_locks_scope_key_idx" ON "setting_locks" USING btree (coalesce("server_id", '00000000-0000-0000-0000-000000000000'::uuid),"key");--> statement-breakpoint
CREATE INDEX "setting_locks_server_idx" ON "setting_locks" USING btree ("server_id");--> statement-breakpoint
-- Lock server settings (1 << 18; 0.9.0) for the seeded Admin role.
UPDATE "instance_roles" SET "permissions" = "permissions" | 262144 WHERE "builtin" = 'admin';
