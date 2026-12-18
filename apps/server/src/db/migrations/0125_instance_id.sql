-- 0.9.18: the instance's own id, which it writes to its storage (.slandr-instance, lib/bucketOwner.ts) so that removing
-- files nothing refers to never runs on another instance's bucket. Each existing row takes a new random id; a backup
-- and its restore keep it, and a copy made for staging is given a new one (docs/admins/storage.md).
ALTER TABLE "instance_settings" ADD COLUMN "instance_id" uuid DEFAULT gen_random_uuid() NOT NULL;
