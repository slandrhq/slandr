-- 0.9.11: a forwarded message keeps a copy of what was forwarded (who wrote it, what it said, when), and where it came from while that still exists.
CREATE TABLE "message_forwards" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"source_message_id" uuid,
	"source_channel_id" uuid,
	"author_id" text,
	"author_name" text NOT NULL,
	"content" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_forwards" ADD CONSTRAINT "message_forwards_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_forwards" ADD CONSTRAINT "message_forwards_source_message_id_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_forwards" ADD CONSTRAINT "message_forwards_source_channel_id_channels_id_fk" FOREIGN KEY ("source_channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_forwards" ADD CONSTRAINT "message_forwards_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_forwards_source_idx" ON "message_forwards" USING btree ("source_message_id") WHERE source_message_id is not null;
