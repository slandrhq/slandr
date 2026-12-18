-- 0.10.0 (F4 fix round 5): a join held for an account that signed up through an 18+ server's invite before saying it's
-- 18 or older. The sign-up takes the invite's use; once the account says so, accepting that invite joins it without
-- another use, whatever the invite says since. Goes with the account, the invite or the server.
CREATE TABLE "held_joins" (
	"user_id" text PRIMARY KEY NOT NULL,
	"invite_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "held_joins" ADD CONSTRAINT "held_joins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_joins" ADD CONSTRAINT "held_joins_invite_id_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."invites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_joins" ADD CONSTRAINT "held_joins_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
