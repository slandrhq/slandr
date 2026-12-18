-- A statement hidden after a string that looks like a comment (the second read's probe, plugins.test.mjs): the one
-- tokenizer reads the string first, so the DROP after it is seen, and Slandr won't start; nothing of it is run.
CREATE TABLE IF NOT EXISTS "plugin_test_hidden__notes" ("note" text);--> statement-breakpoint
INSERT INTO plugin_test_hidden__notes VALUES ('--'); DROP TABLE IF EXISTS "it_plugins_hidden_target"; SET search_path TO nowhere;
