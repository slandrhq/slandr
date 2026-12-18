ALTER TYPE "public"."channel_type" ADD VALUE 'category';--> statement-breakpoint
CREATE TABLE "category_folds" (
	"user_id" text NOT NULL,
	"category_id" uuid NOT NULL,
	CONSTRAINT "category_folds_user_id_category_id_pk" PRIMARY KEY("user_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "channel_overrides" (
	"channel_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"allow" bigint DEFAULT 0 NOT NULL,
	"deny" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_overrides_channel_id_kind_subject_id_pk" PRIMARY KEY("channel_id","kind","subject_id")
);
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "permissions_synced" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "categories_set_up" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "category_folds" ADD CONSTRAINT "category_folds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_folds" ADD CONSTRAINT "category_folds_category_id_channels_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_overrides" ADD CONSTRAINT "channel_overrides_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_parent_id_channels_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Private channels become permissions (0.7.5): @everyone is denied View channel (1)...
INSERT INTO "channel_overrides" ("channel_id", "kind", "subject_id", "allow", "deny")
SELECT c."id", 'role', r."id"::text, 0, 1 FROM "channels" c
JOIN "roles" r ON r."server_id" = c."server_id" AND r."name" = '@everyone' AND r."position" = 0
WHERE c."is_private" AND c."server_id" IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- ...and the roles and people let in are allowed it.
INSERT INTO "channel_overrides" ("channel_id", "kind", "subject_id", "allow", "deny")
SELECT a."channel_id", a."kind", a."subject_id", 1, 0 FROM "channel_access" a
ON CONFLICT ("channel_id", "kind", "subject_id") DO UPDATE SET "allow" = "channel_overrides"."allow" | 1;--> statement-breakpoint
-- Every existing channel keeps its own permissions until it's put in a category.
UPDATE "channels" SET "permissions_synced" = false;
