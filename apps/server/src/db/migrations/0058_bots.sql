CREATE TABLE "bot_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" text NOT NULL,
	"hash" text NOT NULL,
	"prefix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "is_bot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "bot_owner_id" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "bots_per_account" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_tokens" ADD CONSTRAINT "bot_tokens_bot_id_user_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_tokens_hash_idx" ON "bot_tokens" USING btree ("hash");--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_bot_owner_id_user_id_fk" FOREIGN KEY ("bot_owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_bot_owner_idx" ON "user" USING btree ("bot_owner_id");