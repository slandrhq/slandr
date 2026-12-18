-- Servers made before CREATE_INVITE existed: everyone can make invites, as
-- on new servers (Permissions.CREATE_INVITE = 65536).
UPDATE "roles" SET "permissions" = "permissions" | 65536 WHERE "name" = '@everyone';--> statement-breakpoint
-- Servers with no roles besides @everyone get the defaults new servers start
-- with (DEFAULT_ROLES in shared): Ministrator 159528, Moderator 8968.
INSERT INTO "roles" ("server_id", "name", "permissions", "color", "position")
SELECT s."id", r."name", r."permissions", r."color", r."position"
FROM "servers" s
CROSS JOIN (VALUES ('Ministrator', 159528, '#5b47b0', 2), ('Moderator', 8968, '#2f7d70', 1))
  AS r("name", "permissions", "color", "position")
WHERE NOT EXISTS (SELECT 1 FROM "roles" x WHERE x."server_id" = s."id" AND x."name" <> '@everyone');
