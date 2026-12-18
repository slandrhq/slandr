CREATE TABLE "mail_server_proposals" (
	"slot" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"smtp_host" text NOT NULL,
	"smtp_port" integer NOT NULL,
	"smtp_encryption" text NOT NULL,
	"smtp_username" text,
	"smtp_password" text,
	"smtp_from" text NOT NULL,
	"proposed_by_id" text NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"told_old_server" boolean DEFAULT false NOT NULL,
	CONSTRAINT "mail_server_proposals_one" CHECK ("slot" = 1)
);
--> statement-breakpoint
ALTER TABLE "mail_server_proposals" ADD CONSTRAINT "mail_server_proposals_proposed_by_id_user_id_fk" FOREIGN KEY ("proposed_by_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
