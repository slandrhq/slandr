ALTER TABLE "instance_settings" ADD COLUMN "smtp_host" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "smtp_port" integer;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "smtp_encryption" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "smtp_username" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "smtp_password" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "smtp_from" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "email_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "email_last_test_at" timestamp;