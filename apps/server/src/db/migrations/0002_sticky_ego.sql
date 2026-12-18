ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_user_id_role_id_pk" PRIMARY KEY("user_id","role_id");--> statement-breakpoint
ALTER TABLE "server_members" ADD CONSTRAINT "server_members_user_id_server_id_pk" PRIMARY KEY("user_id","server_id");--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "channel_id" uuid;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;