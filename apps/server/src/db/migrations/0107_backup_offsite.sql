-- 0.9.18: copies off the machine (Instance admin → Backups). The backup container writes all of it: it holds where
-- copies go, their credentials and the repository's password in its own /state, never here. backup_settings gains the
-- container's two public keys (the X25519 key the server seals a bucket's secret to, and its SSH key for the server
-- copies go to), what the page shows of the setup (never a secret: a bucket's key ID, which names the key, but not
-- its secret), the pinned host key's fingerprint, what the last test found, and the last copy. instance_backups gains
-- each backup's copy.
ALTER TABLE "backup_settings" ADD COLUMN "service_public_key" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "service_ssh_key" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_kind" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_label" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_settings" jsonb;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_keep_days" integer DEFAULT 30 NOT NULL;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_private" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_host_key" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_no_delete" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_tested_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_last_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_last_ok" boolean;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_last_bytes" bigint;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_last_reason" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "offsite_last_error" text;
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD CONSTRAINT "backup_settings_offsite_kind" CHECK ("offsite_kind" IS NULL OR "offsite_kind" IN ('s3', 'sftp'));
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD CONSTRAINT "backup_settings_offsite_keep_days" CHECK ("offsite_keep_days" BETWEEN 1 AND 3650);
--> statement-breakpoint
ALTER TABLE "instance_backups" ADD COLUMN "offsite_state" text;
--> statement-breakpoint
ALTER TABLE "instance_backups" ADD COLUMN "offsite_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "instance_backups" ADD COLUMN "offsite_bytes" bigint;
--> statement-breakpoint
ALTER TABLE "instance_backups" ADD CONSTRAINT "instance_backups_offsite_state" CHECK ("offsite_state" IS NULL OR "offsite_state" IN ('copied', 'failed'));
