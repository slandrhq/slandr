CREATE TABLE IF NOT EXISTS "plugin_test_plugin__notes" ("id" serial PRIMARY KEY, "note" text NOT NULL);--> statement-breakpoint
INSERT INTO "plugin_test_plugin__notes" ("note") VALUES ('made by the test plugin''s own migration');
