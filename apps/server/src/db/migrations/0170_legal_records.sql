-- 0.10.3 (0103-legal-code S3): a record of the exact text people accepted or were shown. Every save of the front page
-- (the instance's rules and terms) and of the new privacy notice adds a row to instance_document_revisions, which is
-- never updated or deleted (an editor's account deletion only empties saved_by). instance_settings points at the current
-- row of each (null while the page is empty). An account keeps the front page's revision it accepted and the privacy
-- notice's revision in force when it signed up, beside about_accepted_version and about_accepted_at.
CREATE TABLE IF NOT EXISTS "instance_document_revisions" (
  "id" serial PRIMARY KEY NOT NULL,
  "document" text NOT NULL,
  "version" integer NOT NULL,
  "body" text NOT NULL,
  "saved_at" timestamp with time zone DEFAULT now() NOT NULL,
  "saved_by" text,
  "accept_again" boolean DEFAULT false NOT NULL,
  "change_note" text,
  "before_record" boolean DEFAULT false NOT NULL,
  CONSTRAINT "instance_document_revisions_document_check" CHECK ("document" in ('front', 'privacy'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "instance_document_revisions" ADD CONSTRAINT "instance_document_revisions_saved_by_user_id_fk" FOREIGN KEY ("saved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_document_revisions_document_idx" ON "instance_document_revisions" USING btree ("document","id");
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN IF NOT EXISTS "privacy" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN IF NOT EXISTS "privacy_updated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN IF NOT EXISTS "about_revision" integer;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN IF NOT EXISTS "privacy_revision" integer;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "about_accepted_revision" integer;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "privacy_revision_at_sign_up" integer;
--> statement-breakpoint
-- The record starts here: a written front page gets one row with its current text and version, marked as written before
-- the record began (its earlier texts weren't kept). Nobody's acceptance changes, and nobody is asked again.
WITH first AS (
  INSERT INTO "instance_document_revisions" ("document", "version", "body", "saved_at", "accept_again", "before_record")
  SELECT 'front', "about_version", "about", coalesce("about_updated_at", now()), false, true
  FROM "instance_settings" WHERE "id" = 1 AND "about" <> '' AND "about_revision" IS NULL
  RETURNING "id"
)
UPDATE "instance_settings" SET "about_revision" = (SELECT "id" FROM first) WHERE "id" = 1 AND EXISTS (SELECT 1 FROM first);
--> statement-breakpoint
-- A text changed without a recorded save (by hand, in SQL) has no row naming it: its pointer is emptied, so no account
-- is ever recorded against a row whose text isn't the one in force. The app's saves move the pointer in the same
-- transaction (lib/about.ts saveDocument), after this has emptied it.
CREATE OR REPLACE FUNCTION instance_documents_unrecorded() RETURNS trigger AS $$
BEGIN
  IF NEW.about IS DISTINCT FROM OLD.about AND NEW.about_revision IS NOT DISTINCT FROM OLD.about_revision THEN
    NEW.about_revision := NULL;
  END IF;
  IF NEW.privacy IS DISTINCT FROM OLD.privacy AND NEW.privacy_revision IS NOT DISTINCT FROM OLD.privacy_revision THEN
    NEW.privacy_revision := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "instance_settings_documents_recorded" ON "instance_settings";
--> statement-breakpoint
CREATE TRIGGER "instance_settings_documents_recorded" BEFORE UPDATE ON "instance_settings" FOR EACH ROW EXECUTE FUNCTION instance_documents_unrecorded();
