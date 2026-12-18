-- 0.9.18, part three: the encrypted message format, settled once. Each device says the newest encrypted message
-- format it reads (1 until it says), so a conversation writes the newer format only when all its devices read it;
-- and sealed events: a reaction, a vote or a poll's result in an encrypted conversation, sealed like a message, which
-- the conversation's devices count themselves. The server keeps them without knowing what or which message they're about.
ALTER TABLE "e2ee_devices" ADD COLUMN "reads" smallint DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE TABLE "e2ee_sealed" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"author_id" text,
	"epoch" integer NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "e2ee_sealed" ADD CONSTRAINT "e2ee_sealed_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "e2ee_sealed" ADD CONSTRAINT "e2ee_sealed_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "e2ee_sealed_channel_idx" ON "e2ee_sealed" USING btree ("channel_id","created_at","id");
