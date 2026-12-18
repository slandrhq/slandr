ALTER TABLE "channels" ADD COLUMN "member_limit" integer;--> statement-breakpoint
-- Move members (1 << 19) for every role that could already mute others.
UPDATE "roles" SET "permissions" = "permissions" | 524288 WHERE "permissions" & 256 <> 0;
