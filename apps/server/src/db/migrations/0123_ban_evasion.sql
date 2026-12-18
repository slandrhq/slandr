-- 0.9.18, part four: ban evasion. A device's mark (a random id the app keeps on each device, sent at sign-in and as it
-- joins a server), kept on the session it came with as an HMAC, so it lasts as long as that session.
ALTER TABLE "session" ADD COLUMN "device_mark" text;
--> statement-breakpoint
-- An account an Admin deactivated for abuse (the instance's ban): its email and sign-in accounts can't sign up again,
-- and a device of its flags a new account to the Admins. Restoring the account lifts it.
CREATE TABLE "instance_bans" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "reason" text,
  "banned_by_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- A ban whose account was deleted while it held (decided 2026-10-21): a server's (server_id) or the instance's for
-- abuse (server_id null), as it was, with the name the account had, until it ends: lifted by a moderator (an Admin, for
-- the instance's), or its own length running out. Its signals and matches point here instead of at the account.
CREATE TABLE "kept_bans" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "server_id" uuid REFERENCES "servers"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "reason" text,
  "banned_by_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "banned_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone,
  "deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- The account it was kept from, with no foreign key (it is gone): a start-up check undoes a kept ban whose account
  -- still exists (Better Auth's own delete failed after the ban was kept)
  "former_user_id" text
);
--> statement-breakpoint
CREATE INDEX "kept_bans_server_idx" ON "kept_bans" ("server_id", "banned_at");
--> statement-breakpoint
-- What a ban keeps about the banned account, never shown to anyone: HMACs (with a key from the instance's secret) of
-- its email in a normalized form (a confirmed one only), its sign-in accounts (provider and the provider's id), its
-- devices' marks, and its sessions' network addresses (a server's ban only; pruned 90 days after the session was made).
-- Each belongs to a ban of a living account (user_id; a server's go with it, the instance's when it is restored) or to a
-- kept ban (kept_ban_id), whose account was deleted, and goes when that ends.
CREATE TABLE "ban_signals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "server_id" uuid REFERENCES "servers"("id") ON DELETE CASCADE,
  "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "kept_ban_id" uuid REFERENCES "kept_bans"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "value" text NOT NULL,
  "seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ban_signals_ban_fk" FOREIGN KEY ("server_id", "user_id") REFERENCES "server_bans"("server_id", "user_id") ON DELETE CASCADE,
  CONSTRAINT "ban_signals_one_ban" CHECK (("user_id" IS NULL) <> ("kept_ban_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "ban_signals_value_idx" ON "ban_signals" ("kind", "value");
--> statement-breakpoint
CREATE INDEX "ban_signals_ban_idx" ON "ban_signals" ("server_id", "user_id");
--> statement-breakpoint
CREATE INDEX "ban_signals_kept_idx" ON "ban_signals" ("kept_ban_id");
--> statement-breakpoint
-- An account that may belong to someone banned: joining a server that banned them (server_id), or, for the Admins, on
-- a device of an account deactivated for abuse (server_id null). A strong match (email, sign-in account or device)
-- holds them as the new-member wait does until a moderator answers; a weak one (a network address alone) only flags.
-- It points at a ban of a living account (banned_user_id) or at a kept ban, and goes with it.
CREATE TABLE "ban_matches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "server_id" uuid REFERENCES "servers"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "banned_user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "kept_ban_id" uuid REFERENCES "kept_bans"("id") ON DELETE CASCADE,
  "strength" text NOT NULL,
  "status" text DEFAULT 'waiting' NOT NULL,
  "handled_by_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "handled_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ban_matches_ban_fk" FOREIGN KEY ("server_id", "banned_user_id") REFERENCES "server_bans"("server_id", "user_id") ON DELETE CASCADE,
  CONSTRAINT "ban_matches_one_ban" CHECK (("banned_user_id" IS NULL) <> ("kept_ban_id" IS NULL))
);
--> statement-breakpoint
-- One row for each account and ban (partial indexes, which PostgreSQL 14 has, rather than NULLS NOT DISTINCT)
CREATE UNIQUE INDEX "ban_matches_server_one" ON "ban_matches" ("server_id", "user_id", "banned_user_id") WHERE "server_id" IS NOT NULL AND "banned_user_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "ban_matches_instance_one" ON "ban_matches" ("user_id", "banned_user_id") WHERE "server_id" IS NULL AND "banned_user_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "ban_matches_kept_one" ON "ban_matches" ("user_id", "kept_ban_id") WHERE "kept_ban_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "ban_matches_server_idx" ON "ban_matches" ("server_id", "status", "created_at");
--> statement-breakpoint
CREATE INDEX "ban_matches_user_idx" ON "ban_matches" ("user_id", "server_id");
