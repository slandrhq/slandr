ALTER TABLE "instance_settings" ADD COLUMN "attachment_limit_mb" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "link_previews" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "channel_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "uploader_id" text;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "storage_key" text NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "preview_key" text;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "bytes" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "width" integer;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "height" integer;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploader_id_user_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_message_idx" ON "attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "attachments_unsent_idx" ON "attachments" USING btree ("uploader_id","created_at") WHERE message_id is null;