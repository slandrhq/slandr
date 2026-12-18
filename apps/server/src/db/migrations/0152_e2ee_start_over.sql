-- 0.10.0 (E2-2, S12): "Start over" takes every other device of the account out (status 'revoked', a text value like the
-- others): when, and the name of the device it was started over on, so the revoked one can say so at its next start.
ALTER TABLE "e2ee_devices" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "e2ee_devices" ADD COLUMN "revoked_by" text;
