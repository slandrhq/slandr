ALTER TABLE "user" ADD COLUMN "avatar_letter" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "avatar_color" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "avatar_style" text;--> statement-breakpoint
-- Rose gave way to the brand kit's nine accents; Plum is its nearest.
UPDATE "user" SET "accent" = 'plum' WHERE "accent" = 'rose';
