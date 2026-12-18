CREATE TABLE "e2ee_commits" (
	"channel_id" uuid NOT NULL,
	"epoch" integer NOT NULL,
	"device_id" uuid,
	"data" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "e2ee_commits_channel_id_epoch_pk" PRIMARY KEY("channel_id","epoch")
);
--> statement-breakpoint
CREATE TABLE "e2ee_epoch_keys" (
	"user_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"epoch" integer NOT NULL,
	"wrapped" text NOT NULL,
	CONSTRAINT "e2ee_epoch_keys_user_id_channel_id_epoch_pk" PRIMARY KEY("user_id","channel_id","epoch")
);
--> statement-breakpoint
CREATE TABLE "e2ee_key_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL,
	"data" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "e2ee_welcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"epoch" integer NOT NULL,
	"key_package_id" uuid NOT NULL,
	"data" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "encryption" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "e2ee_devices" ADD COLUMN "signature_key" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "e2ee_epoch" integer;--> statement-breakpoint
ALTER TABLE "e2ee_commits" ADD CONSTRAINT "e2ee_commits_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_epoch_keys" ADD CONSTRAINT "e2ee_epoch_keys_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_epoch_keys" ADD CONSTRAINT "e2ee_epoch_keys_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_key_packages" ADD CONSTRAINT "e2ee_key_packages_device_id_e2ee_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."e2ee_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_welcomes" ADD CONSTRAINT "e2ee_welcomes_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_welcomes" ADD CONSTRAINT "e2ee_welcomes_device_id_e2ee_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."e2ee_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "e2ee_key_packages_device_idx" ON "e2ee_key_packages" USING btree ("device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "e2ee_welcomes_idx" ON "e2ee_welcomes" USING btree ("channel_id","device_id","epoch");