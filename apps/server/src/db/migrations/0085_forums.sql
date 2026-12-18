-- 0.9.11: forum channels (a channel of posts) and stage channels (a voice channel with an audience).
-- The two new values of channel_type aren't used by any migration: a value added to an enum can't be
-- used in the transaction that adds it.
ALTER TYPE "channel_type" ADD VALUE IF NOT EXISTS 'forum';--> statement-breakpoint
ALTER TYPE "channel_type" ADD VALUE IF NOT EXISTS 'stage';--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "forum_require_tag" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "forum_sort" text DEFAULT 'activity' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "thread_locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "thread_locked_by" text;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_thread_locked_by_user_id_fk" FOREIGN KEY ("thread_locked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "forum_posts" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"channel_id" uuid NOT NULL,
	"title" text NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	"pinned_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "forum_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"moderated" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"discord_tag_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum_post_tags" (
	"message_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "forum_post_tags_message_id_tag_id_pk" PRIMARY KEY("message_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_closed_by_user_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forum_tags" ADD CONSTRAINT "forum_tags_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forum_post_tags" ADD CONSTRAINT "forum_post_tags_message_id_forum_posts_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."forum_posts"("message_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forum_post_tags" ADD CONSTRAINT "forum_post_tags_tag_id_forum_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."forum_tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forum_posts_channel_idx" ON "forum_posts" USING btree ("channel_id","closed_at");--> statement-breakpoint
CREATE INDEX "forum_tags_channel_idx" ON "forum_tags" USING btree ("channel_id","position");--> statement-breakpoint
CREATE INDEX "forum_post_tags_tag_idx" ON "forum_post_tags" USING btree ("tag_id");
