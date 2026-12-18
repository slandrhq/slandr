-- 0.9.21: a transfer's outgoing Principal chooses the role they keep (the Provost by default, any other role, or none),
-- kept with the pending request and given when it's accepted. keep_role_name is the role's name as it was chosen, so a
-- role deleted before the request was accepted (keep_role_id set to null by the delete) can still be named in the
-- notice that says they have no role there. keep_none: they chose none (or the server had no role to keep).
ALTER TABLE "ownership_transfers" ADD COLUMN "keep_role_id" uuid;--> statement-breakpoint
ALTER TABLE "ownership_transfers" ADD CONSTRAINT "ownership_transfers_keep_role_id_roles_id_fk" FOREIGN KEY ("keep_role_id") REFERENCES "roles"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ownership_transfers" ADD COLUMN "keep_role_name" text;--> statement-breakpoint
ALTER TABLE "ownership_transfers" ADD COLUMN "keep_none" boolean NOT NULL DEFAULT false;--> statement-breakpoint
-- A request pending across the update gives what it would have given before: the role marked Provost, else the
-- highest role (0140's rule, as accepting read it), else nothing
UPDATE "ownership_transfers" t SET "keep_role_id" = r."id", "keep_role_name" = r."name"
FROM (
  SELECT DISTINCT ON ("server_id") "id", "server_id", "name"
  FROM "roles"
  WHERE "position" > 0
  ORDER BY "server_id", ("seeded" IS NOT DISTINCT FROM 'provost') DESC, "position" DESC
) r
WHERE t."status" = 'pending' AND r."server_id" = t."server_id";--> statement-breakpoint
UPDATE "ownership_transfers" SET "keep_none" = true WHERE "status" = 'pending' AND "keep_role_id" IS NULL;
