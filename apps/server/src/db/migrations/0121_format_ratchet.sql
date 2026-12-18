-- 0.9.18, part three (a second read): the newer encrypted format can't be held back for ever. A conversation that has
-- written format 2 never goes back to format 1 (`e2ee_format`), and from fourteen days after this instance took the
-- newer format (`e2ee_format2_since`, when this migration ran) every encrypted conversation writes it, whatever its
-- devices' rows say.
ALTER TABLE "channels" ADD COLUMN "e2ee_format" smallint DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "e2ee_format2_since" timestamp with time zone DEFAULT now() NOT NULL;
