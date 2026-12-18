-- 0.9.21: the collegiate rank names. The two roles every server is seeded with are marked, so Slandr finds them by
-- what they are rather than by name (a transfer's outgoing owner keeps the Provost): 'provost' (it was the
-- Ministrator) and 'proctor' (the Moderator). A role still named and coloured exactly as it was seeded is renamed;
-- one a server renamed or recoloured keeps what it chose, and one still named so with another colour is marked
-- without renaming. One mark of each kind a server, its highest such role. Nobody's change: no audit entry.
ALTER TABLE "roles" ADD COLUMN "seeded" text;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_seeded_check" CHECK ("seeded" IN ('provost', 'proctor'));--> statement-breakpoint
UPDATE "roles" r SET "seeded" = m."seeded"
FROM (
  SELECT DISTINCT ON ("server_id", "seeded") "id", "seeded"
  FROM (
    SELECT "id", "server_id", "position", "color",
      CASE "name" WHEN 'Ministrator' THEN 'provost' WHEN 'Moderator' THEN 'proctor' END AS "seeded",
      CASE "name" WHEN 'Ministrator' THEN '#5b47b0' WHEN 'Moderator' THEN '#2f7d70' END AS "seeded_color"
    FROM "roles"
    WHERE "name" IN ('Ministrator', 'Moderator')
  ) c
  ORDER BY "server_id", "seeded", (lower(coalesce(c."color", '')) = c."seeded_color") DESC, "position" DESC
) m
WHERE r."id" = m."id";--> statement-breakpoint
UPDATE "roles" SET "name" = 'Provost' WHERE "seeded" = 'provost' AND "name" = 'Ministrator' AND lower(coalesce("color", '')) = '#5b47b0';--> statement-breakpoint
UPDATE "roles" SET "name" = 'Proctor' WHERE "seeded" = 'proctor' AND "name" = 'Moderator' AND lower(coalesce("color", '')) = '#2f7d70';--> statement-breakpoint
CREATE UNIQUE INDEX "roles_seeded_unique" ON "roles" ("server_id", "seeded") WHERE "seeded" IS NOT NULL;
