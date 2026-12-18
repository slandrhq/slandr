-- 0.9.19, part twelve's second read: which queue (the uploads disk's own id) holds a video job's original, so a process
-- on another machine never takes it, and how many times a stop cut it off (not counted as one of its tries).
ALTER TABLE "video_jobs" ADD COLUMN "restarts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "video_jobs" ADD COLUMN "queue" text;
