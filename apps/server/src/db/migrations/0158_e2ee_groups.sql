-- 0.10.0 (E3-3, S38): the instance's record of who is in each encrypted conversation's MLS group, derived from the
-- public commits it keeps. Each commit row says whether it is an ordinary commit or a restart (a new generation of the
-- group: a later batch of E3-3), and which generation it belongs to; every row from before is generation 0's commit.
-- e2ee_groups holds one row per conversation: its generation, the server epoch that generation starts at, the epoch
-- the record is at, and its leaves (one entry per leaf index, null for a blank; the column null when unknown) and its
-- parent nodes' HPKE keys (one entry per parent node, by its place in the tree's array; null with the leaves). A
-- conversation from before gets its row at its next commit, by replaying its commits. A generation's first commit keeps
-- its creator's leaf HPKE key (leaf_key: an add-only commit doesn't carry it), so the replay knows it too.
ALTER TABLE "e2ee_commits" ADD COLUMN "kind" text DEFAULT 'commit' NOT NULL;--> statement-breakpoint
ALTER TABLE "e2ee_commits" ADD COLUMN "generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "e2ee_commits" ADD COLUMN "leaf_key" text;--> statement-breakpoint
CREATE INDEX "e2ee_commits_restart_idx" ON "e2ee_commits" USING btree ("channel_id","epoch") WHERE "e2ee_commits"."kind" = 'restart';--> statement-breakpoint
CREATE TABLE "e2ee_groups" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"since" integer DEFAULT 1 NOT NULL,
	"epoch" integer NOT NULL,
	"leaves" jsonb,
	"parents" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "e2ee_groups" ADD CONSTRAINT "e2ee_groups_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
