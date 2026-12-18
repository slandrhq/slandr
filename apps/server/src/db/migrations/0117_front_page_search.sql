-- 0.9.18, part five (5a): About becomes the Front page, with search and sharing on it, and server banners.
-- The instance's search title and description (empty: made from its name and welcome), its preview image for shared
-- links, its Google and Bing verification codes (each a plain token, a meta tag on the front page only), and
-- "Keep this instance out of search engines".
ALTER TABLE "instance_settings" ADD COLUMN "search_title" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "search_description" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "search_image" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "google_verification" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "bing_verification" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "search_hidden" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- A server's banner (3 : 1) and whether it shows at the top of its channel list; a public server's own search title,
-- description and preview image, "Keep this server out of search engines", and the card image the server draws
-- itself (its icon and name on its colour, or its banner over that strip) with what it was drawn from.
ALTER TABLE "servers" ADD COLUMN "banner_url" text;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "banner_in_app" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "search_title" text;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "search_description" text;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "search_image" text;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "search_hidden" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "card_url" text;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "card_key" text;
