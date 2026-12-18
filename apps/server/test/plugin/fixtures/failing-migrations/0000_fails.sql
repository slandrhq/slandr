-- A plugin's migration that passes the check but fails as it runs (plugins.test.mjs): the table it writes to isn't there.
-- Drizzle runs a plugin's new migrations in one transaction, so nothing of it is kept.
CREATE TABLE IF NOT EXISTS "plugin_test_failing__made" ("id" serial PRIMARY KEY);--> statement-breakpoint
INSERT INTO "plugin_test_failing__missing" ("id") VALUES (1);
