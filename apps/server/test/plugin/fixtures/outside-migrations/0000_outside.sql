-- A plugin's migration that reaches outside its own (plugin_test_outside__): Slandr won't start with it, nothing run.
CREATE TABLE IF NOT EXISTS "plugin_test_outside__ok" ("id" serial PRIMARY KEY);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "elsewhere_notes" ("id" serial PRIMARY KEY);
