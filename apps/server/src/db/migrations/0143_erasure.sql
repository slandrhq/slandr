-- 0.9.21: Delete account → Also delete everything I posted. The account is marked as being deleted (erasing_at): it's
-- signed out everywhere and refuses every sign-in from then on, and the erasure job (lib/erasure.ts, the instance jobs'
-- lane "erasure", one at a time, the oldest request first) deletes what it posted, then deletes the account. The lane
-- is text with no check, so it needs nothing here. What a hold keeps back is recorded in erasure_held, below.
ALTER TABLE "user" ADD COLUMN "erasing_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "user_erasing_idx" ON "user" ("erasing_at") WHERE "erasing_at" IS NOT NULL;
--> statement-breakpoint
-- What a deletion guard (a legal hold) kept back of an account deleted with everything it posted: each message (or
-- someone else's forward of one, whose copy is blanked), the account it was (by id, no foreign key: the account goes)
-- and the name it had, for the sweep that deletes it once the guard lets it go (lib/erasure.ts). The message's own
-- author goes to null with the account, so this is the only record of whose it was; it goes with the message.
CREATE TABLE "erasure_held" (
  "message_id" uuid PRIMARY KEY NOT NULL,
  "channel_id" uuid NOT NULL,
  "server_id" uuid,
  "account_id" text NOT NULL,
  "name" text NOT NULL,
  "held_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- 'message': one of its own messages; 'forward': someone else's forward of one (its copied words, name and files)
  "kind" text DEFAULT 'message' NOT NULL,
  -- When the guard was last asked, and how many times: asked again after 2^tries minutes, at most a day apart
  "asked_at" timestamp with time zone DEFAULT now() NOT NULL,
  "tries" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "erasure_held_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE,
  CONSTRAINT "erasure_held_kind_check" CHECK ("kind" IN ('message', 'forward'))
);--> statement-breakpoint
CREATE INDEX "erasure_held_account_idx" ON "erasure_held" ("account_id");
