-- 0.9.18: room on the disk (lib/storage.ts). Admins are warned under the larger of 10% of the disk and 2 GiB free,
-- and uploads are refused under 1 GiB, so Postgres keeps room to run.
ALTER TABLE "instance_settings" ADD COLUMN "storage_warn_percent" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "storage_warn_gb" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "storage_floor_gb" integer DEFAULT 1 NOT NULL;
