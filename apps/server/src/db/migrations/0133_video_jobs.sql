-- 0.9.19, part twelve: videos wait their turn. A video is accepted at once: its original waits in the queue's folder on
-- the server's own disk (never served, never backed up) with a row here, and its attachment is 'preparing' until the
-- worker has stored its clean copy ('failed' when none could be made). Taken in order under FOR UPDATE SKIP LOCKED.
ALTER TABLE "attachments" ADD COLUMN "state" text;
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "state_reason" text;
--> statement-breakpoint
CREATE TABLE "video_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"attachment_id" uuid,
	"server_id" uuid,
	"owner_id" text,
	"source" text DEFAULT 'upload' NOT NULL,
	"original" text NOT NULL,
	"file_name" text,
	"video_kind" text NOT NULL,
	"bytes" bigint NOT NULL,
	"max_bytes" bigint NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "video_jobs" ADD CONSTRAINT "video_jobs_attachment_id_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "video_jobs" ADD CONSTRAINT "video_jobs_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "video_jobs" ADD CONSTRAINT "video_jobs_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "video_jobs_waiting_idx" ON "video_jobs" USING btree ("created_at") WHERE state = 'waiting';
--> statement-breakpoint
CREATE INDEX "video_jobs_attachment_idx" ON "video_jobs" USING btree ("attachment_id") WHERE attachment_id is not null;
--> statement-breakpoint
CREATE INDEX "video_jobs_server_idx" ON "video_jobs" USING btree ("server_id") WHERE server_id is not null;
--> statement-breakpoint
CREATE INDEX "video_jobs_owner_idx" ON "video_jobs" USING btree ("owner_id") WHERE state in ('waiting', 'preparing');
