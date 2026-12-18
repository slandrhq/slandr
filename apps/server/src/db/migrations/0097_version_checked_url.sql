-- 0.9.14, Home's cards: the address the check for a newer Slandr last heard
-- from, so its answer is forgotten when the address changes or goes.
ALTER TABLE "instance_settings" ADD COLUMN "version_checked_url" text;
