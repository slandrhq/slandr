-- 0.10.0 (S7, W4-1): bots are added only where their owner allows. A public bot can be added by anyone with Manage
-- server; a bot that isn't (every bot, to begin with: existing ones too) only by its owner or an instance Admin who
-- holds Manage users. Servers a bot is already in keep it. And a bot's own count of what it did each UTC day, which the
-- Claude bot keeps its overall daily cap with, so a restart doesn't start the count again.
ALTER TABLE "user" ADD COLUMN "bot_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE "bot_usage" (
	"bot_id" text NOT NULL,
	"day" date NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "bot_usage_pk" PRIMARY KEY("bot_id","day")
);--> statement-breakpoint
ALTER TABLE "bot_usage" ADD CONSTRAINT "bot_usage_bot_id_user_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
