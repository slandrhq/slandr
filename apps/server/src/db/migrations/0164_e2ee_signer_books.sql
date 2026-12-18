-- 0.10.0 (E3-5, decision E35-D1 (b)): each device's own record of who could sign format 3 in a conversation (the devices
-- it saw in the conversation's group, their signing keys and the epochs each was there), sealed by the device under the
-- account's backup key, as the account's epoch keys are (e2ee_epoch_keys). A device reading history from the backup
-- opens its account's records to check a format-3 message's signer at an epoch it didn't hold a tree for. One row per
-- device per conversation, replaced by that device's next. `device_id` is a bare id, with no foreign key: a removed
-- device's record stays with the account (its epochs are history the other devices still read). A record's contents are
-- stored as the device sealed them under the account's backup key, and the server doesn't open them; it can withhold one
-- or hand back an older one.
CREATE TABLE "e2ee_signer_books" (
	"user_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"wrapped" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "e2ee_signer_books_user_id_channel_id_device_id_pk" PRIMARY KEY("user_id","channel_id","device_id")
);
--> statement-breakpoint
ALTER TABLE "e2ee_signer_books" ADD CONSTRAINT "e2ee_signer_books_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "e2ee_signer_books" ADD CONSTRAINT "e2ee_signer_books_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
