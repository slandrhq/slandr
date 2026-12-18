ALTER TABLE "server_archives" ADD COLUMN "preview" jsonb;--> statement-breakpoint
ALTER TABLE "server_archives" ADD COLUMN "upload_path" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "imported_author" text;--> statement-breakpoint
-- Import servers (1 << 19; 0.9.2): who may bring a server in from an archive.
-- The seeded Admin role gets it, as new instances do; Hosts and Users don't.
UPDATE "instance_roles" SET "permissions" = "permissions" | 524288 WHERE "builtin" = 'admin';
