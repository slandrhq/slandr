-- 0.10.0 (E2-3, S32): the account's backup key changes (a new version) when an active device is removed, a new recovery
-- key is made, or the account starts over. Each account's row says which version it holds now, and keeps the account's
-- device list sealed under that version's key (the devices the next change hands the new key to, and every older key,
-- so a device given the newest one reads what came before). Rows from before are version 1, with no list yet: the
-- first device that holds the key and opens after the update writes it.
ALTER TABLE "e2ee_backups" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "e2ee_backups" ADD COLUMN "sealed_list" text;
