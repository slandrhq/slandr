-- 0.10.0 (K1): a device pass (lib/knownDevice.ts) given before an account's sessions were last signed out counts for
-- nothing; when that was is kept on the account. And accounts are read by their user's id (the credential account's
-- updated time for the same check, and Better Auth's own sign-in): an index on it, so neither scans every account.
ALTER TABLE "user" ADD COLUMN "sessions_revoked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "account_user_id_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
-- Instance admin → Sign-in's switch for the email-wide count of wrong passwords (on: as before)
ALTER TABLE "instance_settings" ADD COLUMN "password_count_per_email" boolean DEFAULT true NOT NULL;
