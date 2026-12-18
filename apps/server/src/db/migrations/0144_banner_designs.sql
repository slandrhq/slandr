-- 0.9.21: banners made in the app. A banner made from a colour, a two-colour gradient with its angle, or a pattern
-- (dots, grid, waves, stripes) at a scale, with an optional line of text, is kept as a description rather than a file
-- (@slandr/interface's BannerDesign: { kind, colors, angle?, pattern?, scale?, text? }) on an account, on a server
-- profile and on a server. An uploaded banner still wins where there is one; the made one is kept beside it and shown
-- again if the picture is removed. Nothing is backfilled: a banner colour already chosen (banner_color) reads as a
-- made banner of that colour where there's no description.
ALTER TABLE "user" ADD COLUMN "banner_design" jsonb;--> statement-breakpoint
ALTER TABLE "server_members" ADD COLUMN "banner_design" jsonb;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "banner_design" jsonb;
