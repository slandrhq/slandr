-- 0.9.12, keeping servers safe, the second round.
-- Filters: a named set of words with one answer, its channels and the roles it skips. A null server_id is the
-- instance's own, read in every server. The word filters a server had become its first filters, unchanged: the same
-- words, matched as before (no dressed-up spellings), refused, and reported where they were.
CREATE TABLE "filters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid,
	"name" text NOT NULL,
	"words" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"loose" boolean DEFAULT true NOT NULL,
	"action" text DEFAULT 'refuse' NOT NULL,
	"timeout_minutes" integer DEFAULT 10 NOT NULL,
	"report" boolean DEFAULT false NOT NULL,
	"scope" text DEFAULT 'all' NOT NULL,
	"channel_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"exempt_role_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"preset" text,
	"preset_version" text,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "filters" ADD CONSTRAINT "filters_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filters" ADD CONSTRAINT "filters_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "filters_server_idx" ON "filters" USING btree ("server_id","created_at");--> statement-breakpoint
INSERT INTO "filters" ("server_id", "name", "words", "loose", "action", "report", "created_at")
	SELECT "server_id", 'Word filters', jsonb_agg("pattern" ORDER BY "created_at"), false, 'refuse', false, min("created_at")
	FROM "word_filters" WHERE NOT "report" GROUP BY "server_id";--> statement-breakpoint
INSERT INTO "filters" ("server_id", "name", "words", "loose", "action", "report", "created_at")
	SELECT "server_id", 'Word filters, reported', jsonb_agg("pattern" ORDER BY "created_at"), false, 'refuse', true, min("created_at")
	FROM "word_filters" WHERE "report" GROUP BY "server_id";--> statement-breakpoint
DROP TABLE "word_filters";--> statement-breakpoint
-- The numbers a server judges spam and a raid by, and its link rules: what it changed, the rest takes the defaults.
ALTER TABLE "servers" ADD COLUMN "safety_rules" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- A lockdown that started by itself lifts by itself then; a raid spotted, until it's put away.
ALTER TABLE "servers" ADD COLUMN "locked_down_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "raid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "raid_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- A message a filter or a link rule holds for a moderator. It is no message yet: nothing that reads messages finds it.
CREATE TABLE "held_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"author_id" text NOT NULL,
	"parent_id" uuid,
	"nonce" text NOT NULL,
	"content" text NOT NULL,
	"title" text,
	"tag_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attachment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"held_by" text NOT NULL,
	"filter_id" uuid,
	"filter_name" text NOT NULL,
	"word" text,
	"hit" text,
	"status" text DEFAULT 'waiting' NOT NULL,
	"note" text,
	"message_id" uuid,
	"handled_by_id" text,
	"handled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "held_messages" ADD CONSTRAINT "held_messages_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_messages" ADD CONSTRAINT "held_messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_messages" ADD CONSTRAINT "held_messages_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_messages" ADD CONSTRAINT "held_messages_handled_by_id_user_id_fk" FOREIGN KEY ("handled_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "held_messages_server_idx" ON "held_messages" USING btree ("server_id","status","created_at");--> statement-breakpoint
CREATE INDEX "held_messages_author_idx" ON "held_messages" USING btree ("author_id","channel_id","status");--> statement-breakpoint
-- A held message's files wait with it, and aren't swept as never sent.
ALTER TABLE "attachments" ADD COLUMN "held_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_held_id_held_messages_id_fk" FOREIGN KEY ("held_id") REFERENCES "public"."held_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Posted after being held: when it was really sent.
ALTER TABLE "messages" ADD COLUMN "held_sent_at" timestamp with time zone;--> statement-breakpoint
-- A ban with a length ends by itself.
ALTER TABLE "server_bans" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "server_bans_expires_idx" ON "server_bans" USING btree ("expires_at") WHERE expires_at is not null;--> statement-breakpoint
-- An age-restricted channel, and each account's one answer to "are you 18 or older?" (null: not asked yet).
ALTER TABLE "channels" ADD COLUMN "age_restricted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "adult" boolean;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "adult_answered_at" timestamp with time zone;--> statement-breakpoint
-- The instance's list of known scam sites: where it is fetched from and what the instance adds or never blocks
-- (instance_settings.scam_list), and the fetched sites themselves.
ALTER TABLE "instance_settings" ADD COLUMN "scam_list" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE "scam_sites" (
	"host" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
-- What a notice carries besides its sentence: a held message that was turned down comes back with its text.
ALTER TABLE "user_notices" ADD COLUMN "data" jsonb;--> statement-breakpoint
-- The invite a member came in by, so a raid's joiners can be traced to the invite to revoke.
ALTER TABLE "server_members" ADD COLUMN "joined_via" text;--> statement-breakpoint
-- Manage safety (instance permission bit 21): the instance's filters, ready-made lists and scam sites. Admins hold it.
UPDATE "instance_roles" SET "permissions" = "permissions" | 2097152 WHERE "builtin" = 'admin';--> statement-breakpoint
-- A picture an image scanner (a module's; none ships) wants looked at: the message that carries it is held.
ALTER TABLE "attachments" ADD COLUMN "scan_hold" boolean DEFAULT false NOT NULL;
