-- 0.10.0 (F8, D12): the backup schedule as Instance admin saved it is signed by the server (HMAC-SHA256 under the key
-- the server signs the backup service's jobs with), so the service can tell it from a row written straight to the
-- database. Null on an existing instance until the backup service takes the row as it finds it the first time, or the
-- page saves it.
ALTER TABLE "backup_settings" ADD COLUMN IF NOT EXISTS "schedule_sig" text;
