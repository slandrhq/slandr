-- Run by Postgres once, when its data folder is new. Kept for the development Compose file (docker-compose.yml) and for
-- copies of deploy/compose.yml from before 0.9.18 that still mount it; since 0.9.18 the server's migration 0111 does
-- the same (apps/server/src/db/migrations/0111_database_defaults.sql), so nothing needs this file any more.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
SET timezone = 'UTC';
