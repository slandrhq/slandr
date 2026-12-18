-- 0.10.0 (E3-3, S38): a commit is posted by the device that signs it, and a key package's keys are its own. Each device
-- says whether it signs its commits (signs_commits): false for every device from before, which may still post unsigned
-- until its first signed post sets it for good; true for every device made from now on. e2ee_package_keys holds each
-- stored key package's leaf HPKE key and init key, unique across the instance: a package whose key is another's is
-- refused, and so is a commit whose path takes a stored package's key. Packages from before get their rows when claimed.
ALTER TABLE "e2ee_devices" ADD COLUMN "signs_commits" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "e2ee_devices" ALTER COLUMN "signs_commits" SET DEFAULT true;--> statement-breakpoint
CREATE TABLE "e2ee_package_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"key_package_id" uuid NOT NULL
);--> statement-breakpoint
ALTER TABLE "e2ee_package_keys" ADD CONSTRAINT "e2ee_package_keys_key_package_id_e2ee_key_packages_id_fk" FOREIGN KEY ("key_package_id") REFERENCES "public"."e2ee_key_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "e2ee_package_keys_package_idx" ON "e2ee_package_keys" USING btree ("key_package_id");
