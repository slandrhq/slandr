-- 0.9.20: how the Host role spreads. The four ways (instance_settings.hosting, each off until an Admin turns it on),
-- how each Host was made (host_grants), Ask to host's requests (host_requests, one open a person), and the host
-- invites Hosts make, counted by the month (host_invite_counts). Hosts from before 0.9.20 are written as made by an
-- Admin, named when the audit log has the change.
ALTER TABLE "instance_settings" ADD COLUMN "hosting" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
CREATE TABLE "host_grants" (
	"user_id" text PRIMARY KEY NOT NULL,
	"how" text NOT NULL,
	"by_id" text,
	"by_host_invite" boolean DEFAULT false NOT NULL,
	"invite_code" text,
	"at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by_id" text,
	"ended_take" uuid,
	"ended_chain" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "host_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"reply" text,
	"answered_by_id" text,
	"answered_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "host_invite_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"invite_id" uuid,
	"counted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "host_grants" ADD CONSTRAINT "host_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_grants" ADD CONSTRAINT "host_grants_by_id_user_id_fk" FOREIGN KEY ("by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_grants" ADD CONSTRAINT "host_grants_ended_by_id_user_id_fk" FOREIGN KEY ("ended_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_requests" ADD CONSTRAINT "host_requests_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_requests" ADD CONSTRAINT "host_requests_answered_by_id_user_id_fk" FOREIGN KEY ("answered_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_invite_counts" ADD CONSTRAINT "host_invite_counts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "host_invite_counts" ADD CONSTRAINT "host_invite_counts_invite_id_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."invites"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "host_grants_by_idx" ON "host_grants" USING btree ("by_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "host_requests_open_idx" ON "host_requests" USING btree ("user_id") WHERE "host_requests"."status" = 'open';
--> statement-breakpoint
CREATE INDEX "host_requests_status_idx" ON "host_requests" USING btree ("status","created_at");
--> statement-breakpoint
CREATE INDEX "host_invite_counts_user_idx" ON "host_invite_counts" USING btree ("user_id","counted_at");
--> statement-breakpoint
-- The Hosts already here: made by an Admin (a host invite or Users), with the Admin's id and the day when the audit log
-- has the role change. builtin is text.
INSERT INTO "host_grants" ("user_id", "how", "by_id", "at")
SELECT u."id", 'admin', a."actor_id", a."created_at"
FROM "user" u
JOIN "instance_roles" r ON r."id" = u."instance_role_id"
LEFT JOIN LATERAL (
	SELECT l."actor_id", l."created_at" FROM "audit_log" l
	WHERE l."action" = 'user.role' AND l."target_user_id" = u."id"
	ORDER BY l."created_at" DESC LIMIT 1
) a ON true
WHERE u."role"::text <> 'creator' AND r."builtin"::text = 'host';
