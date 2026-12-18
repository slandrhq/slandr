-- 0.9.18, part eight: galleries with pictures. A forum's layout, 'list' (as before) or 'gallery' (each post shown by
-- its first picture, and every new post carries one), and where its gallery view starts ('masonry', 'grid', 'large' or
-- 'list'); each person's own choice of view in a gallery, remembered per gallery; alt text on an attachment (up to
-- 1,000 characters, written by its sender); Sensitive on a message (its pictures blurred until someone chooses Show),
-- kept with a held message until it's posted; and each person's "Always show sensitive pictures" (off).
ALTER TABLE "channels" ADD COLUMN "forum_layout" text DEFAULT 'list' NOT NULL;
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "forum_gallery_view" text DEFAULT 'masonry' NOT NULL;
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "alt_text" text;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sensitive" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "held_messages" ADD COLUMN "sensitive" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "show_sensitive" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "gallery_views" (
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "channel_id" uuid NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "view" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("user_id", "channel_id")
);
