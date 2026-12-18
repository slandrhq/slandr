-- 0.9.20: languages. Each person's own (null: follow the browser), the instance's (its public pages, emails to someone
-- with none chosen, and the fallback for everyone), and the languages people can choose (English is always offered,
-- whatever this says; all of them until an Admin turns one off).
ALTER TABLE "user" ADD COLUMN "language" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "language" text DEFAULT 'en' NOT NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "languages" text[] DEFAULT ARRAY['en', 'es', 'pt-BR', 'fr', 'ja']::text[] NOT NULL;
