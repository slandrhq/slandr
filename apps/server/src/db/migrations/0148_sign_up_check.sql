-- 0.10.0 (K4): the sign-up check, Instance admin → Access. 'altcha' is the built-in check (proof of work done by the
-- person's device, lib/signUpCheck.ts); 'turnstile' and 'hcaptcha' are outside providers, with their site key and
-- their secret (encrypted, as klipy_key is) beside it. Off on every instance this migration finds, set up or not: a new
-- instance turns Built in on when its first-run setup finishes (K4-D4), so an Admin of one already running chooses.
ALTER TABLE "instance_settings" ADD COLUMN "sign_up_check" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "sign_up_check_site_key" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "sign_up_check_secret" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_sign_up_check_check" CHECK ("sign_up_check" in ('off', 'altcha', 'turnstile', 'hcaptcha'));
