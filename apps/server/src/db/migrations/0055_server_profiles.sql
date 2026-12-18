ALTER TABLE "user" ADD COLUMN "banner" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "banner_color" text;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "nickname" text;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "avatar" text;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "banner" text;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "banner_color" text;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "bio" text;--> statement-breakpoint
-- New permissions (0.7.7) on servers made before them: Change nickname for
-- @everyone, Manage nicknames for Moderators, both of those and Manage emoji
-- and GIFs for Ministrators (as new servers get them).
UPDATE "roles" SET "permissions" = "permissions" | 16777216 WHERE "name" = '@everyone' AND "position" = 0;--> statement-breakpoint
UPDATE "roles" SET "permissions" = "permissions" | 33554432 WHERE "name" = 'Moderator';--> statement-breakpoint
UPDATE "roles" SET "permissions" = "permissions" | 8388608 | 33554432 WHERE "name" = 'Ministrator';
