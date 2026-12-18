-- 0.10.0 (k4c, S122): group invites. Only an invite ticked "for a group signing up together" lifts a sign-up address's
-- hourly count (lib/invites.ts's groupInvite): an Admin's instance invite, or a server's while Instance admin → Access
-- lets servers make them (off by default). No invite this migration finds is a group invite (K4C-D3), so every one
-- counts sign-ups against the address as 0.9.21 did.
ALTER TABLE "invites" ADD COLUMN "for_group" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "server_group_invites" boolean DEFAULT false NOT NULL;
