-- 0.9.18: the instance's own jobs (lib/jobs.ts): measuring and cleaning the disk in the server, backups in the backup
-- container, operations on the host through the host helper. One at a time in each lane (the unique index on lane
-- while a job is queued or running); the row stays as the job's record when it ends. Not named jobs or backups:
-- e2ee_backups exists.
CREATE TABLE "instance_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lane" text NOT NULL,
	"runner" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"requested_by" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"progress" jsonb,
	"result" jsonb,
	"error" text,
	"lines" text[] DEFAULT '{}'::text[] NOT NULL,
	"stop_requested_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "instance_jobs" ADD CONSTRAINT "instance_jobs_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "instance_jobs_lane_busy_idx" ON "instance_jobs" USING btree ("lane") WHERE "status" in ('queued', 'running');
--> statement-breakpoint
CREATE INDEX "instance_jobs_lane_idx" ON "instance_jobs" USING btree ("lane","created_at");
--> statement-breakpoint
CREATE INDEX "instance_jobs_queued_idx" ON "instance_jobs" USING btree ("runner","created_at") WHERE "status" = 'queued';
