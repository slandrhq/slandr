-- 0.10.3 (0103-legal-code S4): where this instance's Admins publish its source, for /source and GET
-- /api/instance/source. Empty (null) on every instance until an Admin sets it: an unmodified release needs nothing, as
-- /source names the official archive of the version it runs.
ALTER TABLE "instance_settings" ADD COLUMN IF NOT EXISTS "source_url" text;
