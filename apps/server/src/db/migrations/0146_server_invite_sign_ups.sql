-- 0.10.0 (S80, W5-9): Instance admin → Access decides whether a server's invite (or a public server's Join link) can
-- create an account while registration is invite-only, and how many accounts each one may create. On, with no limit, by
-- default: every instance goes on as it did. An invite counts the accounts made through it from now on.
ALTER TABLE "instance_settings" ADD COLUMN "server_invites_create_accounts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "server_invite_sign_ups" integer;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_server_invite_sign_ups_check" CHECK ("server_invite_sign_ups" is null or "server_invite_sign_ups" between 1 and 10000);--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "sign_ups" integer DEFAULT 0 NOT NULL;
