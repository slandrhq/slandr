-- 0.9.14: the Admin orders the instance's themes (Instance admin → Themes), and
-- people see them in that order. Those already installed keep the order they had
-- (by when they were installed); a new one goes last.
ALTER TABLE "instance_themes" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE "instance_themes" SET "position" = n."rank" FROM (SELECT "id", (row_number() OVER (ORDER BY "created_at", "id") - 1)::int AS "rank" FROM "instance_themes") n WHERE "instance_themes"."id" = n."id";
