-- 0.9.20: what a server calls its owner. Null is the default, "Master", in each person's language; a title the Master
-- chose (Server settings → Roles, their own entry) shows as they typed it, like a role's name.
ALTER TABLE "servers" ADD COLUMN "owner_title" text;
