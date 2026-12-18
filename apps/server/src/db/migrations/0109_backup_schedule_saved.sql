-- 0.9.18: when the nightly backup's schedule was last set, by anyone: the BACKUP_NIGHTLY that deploy/setup.sh wrote
-- into deploy/.env (taken once, at the first start), Instance admin → Backups, or deploy/backup.sh --schedule and
-- --unschedule through the backup service. The server takes deploy/.env's setting only while this is empty, so a
-- schedule changed before first-run setup isn't undone by the next start.
ALTER TABLE "backup_settings" ADD COLUMN "schedule_saved_at" timestamp with time zone;
