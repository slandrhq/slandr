-- 0.9.18: what docker/postgres/init.sql did when Postgres made a new database, done by the server's own migrations, so a
-- Compose file can run Slandr from its images alone, with nothing of the repository mounted (the one-click templates in
-- deploy/templates; deploy/compose.yml no longer mounts it either). init.sql did two things:
--  - the uuid-ossp extension. Nothing in Slandr calls it (ids come from gen_random_uuid(), built in since Postgres 13),
--    but every database made so far has it, and a new one should look the same. A database that has it already is left
--    alone: IF NOT EXISTS answers before any privilege is checked.
--  - SET timezone = 'UTC', which lasted only for init.sql's own session. What has kept timestamps in UTC is the
--    container's TZ=UTC, which initdb writes into postgresql.conf. Here it becomes the database's own setting, so it
--    holds whatever server it's on (a Postgres a platform runs, one elsewhere); new sessions get it, and on a database
--    already in UTC (all of them so far) nothing changes.
-- Neither is needed for Slandr to run, so a database user that may not do one (a managed Postgres's, not the database's
-- owner) gets a notice in the log, not a failed start. Each step is a savepoint, which drizzle's one transaction for
-- every pending migration allows.
DO $$
BEGIN
	CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
EXCEPTION WHEN OTHERS THEN
	RAISE NOTICE 'The uuid-ossp extension wasn''t added (%: %); Slandr doesn''t need it.', SQLSTATE, SQLERRM;
END
$$;
--> statement-breakpoint
DO $$
BEGIN
	EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC');
EXCEPTION WHEN OTHERS THEN
	RAISE NOTICE 'The database''s time zone wasn''t set to UTC (%: %); the server''s own setting stands.', SQLSTATE, SQLERRM;
END
$$;
