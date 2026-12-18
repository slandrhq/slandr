-- 0.9.16: Report a call problem. A diagnostic of one call from the device that
-- was in it, with the person's own words, for Instance admin → Call reports;
-- kept 30 days (the hourly sweep), deleted with the account.
CREATE TABLE "call_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"channel_id" uuid,
	"server_name" text,
	"channel_name" text,
	"diagnostic" jsonb NOT NULL,
	"words" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "call_reports" ADD CONSTRAINT "call_reports_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "call_reports" ADD CONSTRAINT "call_reports_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "call_reports_created_idx" ON "call_reports" USING btree ("created_at");
--> statement-breakpoint
CREATE INDEX "call_reports_user_idx" ON "call_reports" USING btree ("user_id");
