ALTER TABLE "servers" ADD COLUMN "public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "public_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "public_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "public_outcome" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "public_note" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "public_decided_by" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "public_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "show_member_count" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "age_restricted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD CONSTRAINT "servers_public_decided_by_user_id_fk" FOREIGN KEY ("public_decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "servers_public_idx" ON "servers" USING btree ("public");--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "public_servers" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "landing_page" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
UPDATE "instance_roles" SET "permissions" = "permissions" | 1048576 WHERE "builtin" = 'admin';
