-- 0.9.20, how the Host role spreads, after its review. Two indexes Earned's check leans on (the audit log by the person
-- it names, server bans by the person banned). A take's record keeps the role they had before it and the one it gave
-- them, so Undo puts back that role and nothing the page asks for. An open request to host that closes because they
-- became a Host another way says why. A Host's host invite remembers it was used, so one whose server is deleted
-- unused is given back. Host invites made before this keep their old meaning: they make only a new account a Host
-- (reaches_users false); every invite made from now on also reaches a User who already has an account.
CREATE INDEX "audit_log_target_idx" ON "audit_log" USING btree ("target_user_id","created_at");
--> statement-breakpoint
CREATE INDEX "server_bans_user_idx" ON "server_bans" USING btree ("user_id");
--> statement-breakpoint
ALTER TABLE "host_grants" ADD COLUMN "ended_from_role_id" uuid;
--> statement-breakpoint
ALTER TABLE "host_grants" ADD COLUMN "ended_to_role_id" uuid;
--> statement-breakpoint
ALTER TABLE "host_grants" ADD CONSTRAINT "host_grants_ended_from_role_id_instance_roles_id_fk" FOREIGN KEY ("ended_from_role_id") REFERENCES "public"."instance_roles"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_grants" ADD CONSTRAINT "host_grants_ended_to_role_id_instance_roles_id_fk" FOREIGN KEY ("ended_to_role_id") REFERENCES "public"."instance_roles"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_requests" ADD COLUMN "closed_reason" text;
--> statement-breakpoint
-- used_at is filled for the host invites already used. A gap, accepted: one used before this whose invite row was
-- deleted already (its server deleted) can't be told from an unused one, so it reads as given back. Only this month's
-- count can change by it, and 0136 is days old.
ALTER TABLE "host_invite_counts" ADD COLUMN "used_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "host_invite_counts" c SET "used_at" = now() FROM "invites" i WHERE i."id" = c."invite_id" AND i."use_count" > 0;
--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "reaches_users" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "invites" ALTER COLUMN "reaches_users" SET DEFAULT true;
