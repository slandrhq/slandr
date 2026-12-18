-- 0.9.18: Manage storage (instance permission bit 22, 4194304), held by the Admin role like the permissions before it.
UPDATE "instance_roles" SET "permissions" = "permissions" | 4194304 WHERE "builtin" = 'admin';
