-- 0.9.18: backups made by the backup container (apps/backup), for Instance admin → Backups. backup_settings is one row:
-- the nightly backup (off until it's turned on: setup.sh turns it on for a new instance), its time in UTC and how many
-- the machine keeps, written by the server; and what the container reports every half minute (when it last answered,
-- its version, the room where backups go) and the day its schedule last ran, written by the container.
-- instance_backups is the list of backup folders in deploy/backups as the container last found them, its own and
-- deploy/backup.sh's alike: the server can't see that folder, so the page lists this.
CREATE TABLE "backup_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"nightly" boolean DEFAULT false NOT NULL,
	"time_utc" text DEFAULT '03:15' NOT NULL,
	"keep" integer DEFAULT 14 NOT NULL,
	"last_scheduled_on" date,
	"service_seen_at" timestamp with time zone,
	"service_version" text,
	"disk_free" bigint,
	"disk_total" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_settings_one_row" CHECK ("id" = 1),
	CONSTRAINT "backup_settings_time_utc" CHECK ("time_utc" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "backup_settings_keep" CHECK ("keep" BETWEEN 1 AND 90)
);
--> statement-breakpoint
INSERT INTO "backup_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE "instance_backups" (
	"stamp" text PRIMARY KEY NOT NULL,
	"bytes" bigint NOT NULL,
	"database_bytes" bigint,
	"uploads_bytes" bigint,
	"has_env" boolean DEFAULT false NOT NULL,
	"complete" boolean DEFAULT true NOT NULL,
	"version" text,
	"job_id" uuid,
	"seconds" integer,
	"created_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "instance_backups" ADD CONSTRAINT "instance_backups_job_id_instance_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."instance_jobs"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "instance_backups_created_idx" ON "instance_backups" USING btree ("created_at");
