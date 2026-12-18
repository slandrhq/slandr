-- 0.10.0 (E3-5): when this instance took encrypted message format 3 (signed bodies, `e2ee_format3_since`), as 0121's
-- `e2ee_format2_since` for format 2. Nothing changes when it runs: every conversation writes what it wrote. Each moves to
-- format 3 once every device in it seen in the last fourteen days says it reads format 3, or fourteen days after this
-- migration ran, whichever comes first, and never back (lib/e2eeFormat.ts).
ALTER TABLE "instance_settings" ADD COLUMN "e2ee_format3_since" timestamp with time zone DEFAULT now() NOT NULL;
