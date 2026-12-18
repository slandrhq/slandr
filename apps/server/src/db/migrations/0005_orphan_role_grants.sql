-- Leaving a server used to keep the leaver's role grants, and rejoining
-- handed them back. Drop grants that no longer have a membership.
DELETE FROM "member_roles" mr
WHERE NOT EXISTS (
  SELECT 1 FROM "server_members" sm WHERE sm."user_id" = mr."user_id" AND sm."server_id" = mr."server_id"
);
