-- 0.9.14: how far Klipy's GIF search may go (g, pg, pg-13 or r), the Admin's choice on Instance admin → Messages.
ALTER TABLE "instance_settings" ADD COLUMN "gif_rating" text DEFAULT 'pg-13' NOT NULL;
