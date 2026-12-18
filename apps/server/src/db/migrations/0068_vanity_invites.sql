ALTER TABLE "invites" ADD COLUMN "vanity" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "vanity_changed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "invites_vanity_idx" ON "invites" USING btree ("server_id") WHERE "invites"."vanity";