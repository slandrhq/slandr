CREATE TABLE "voice_compact" (
	"user_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	CONSTRAINT "voice_compact_user_id_channel_id_pk" PRIMARY KEY("user_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "voice_compact" ADD CONSTRAINT "voice_compact_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_compact" ADD CONSTRAINT "voice_compact_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;