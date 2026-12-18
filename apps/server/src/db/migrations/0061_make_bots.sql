-- Make bots (1 << 17; 0.9.0): who may make bot accounts. The seeded Admin and
-- Host roles get it, as new instances do; Users don't. Existing bots keep
-- working whatever their maker's role, and their maker still manages them.
UPDATE "instance_roles" SET "permissions" = "permissions" | 131072 WHERE "builtin" IN ('admin', 'host');
