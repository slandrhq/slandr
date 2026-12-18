ALTER TABLE "roles" ALTER COLUMN "permissions" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "roles" ALTER COLUMN "permissions" SET DEFAULT 0;