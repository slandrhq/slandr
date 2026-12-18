-- 0.9.19: a public server's tour video, shown under Join on its page ("See inside first") and marked on its cards. Set
-- in Server settings → Overview's Search and sharing by Manage server: up to 2 minutes and 100 MB, MP4 or WebM (H.265
-- refused), copied by the video lane without its metadata, served at /media/tours/<server>/<random>.<mp4|webm> in byte
-- ranges, with its poster (the lane's cover, or a frame or picture chosen later) beside it as .webp. One per server, in
-- its own table, so nothing that sends a server's row sends it.
CREATE TABLE "server_tours" (
  "server_id" uuid PRIMARY KEY NOT NULL REFERENCES "servers"("id") ON DELETE CASCADE,
  "video_url" text NOT NULL,
  "poster_url" text NOT NULL,
  "content_type" text NOT NULL,
  "duration_ms" integer NOT NULL,
  "width" integer,
  "height" integer,
  "bytes" bigint NOT NULL,
  "codec" text,
  "file_name" text,
  "poster_at_ms" integer,
  "uploaded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
