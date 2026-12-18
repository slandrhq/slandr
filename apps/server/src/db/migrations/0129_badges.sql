-- 0.9.19, part nine: badges. A badge is the instance's (server_id null) or a server's; four are built in (founder,
-- bug_hunter, staff, years: one row each, seeded here), the rest made in Instance admin → Badges or Server settings →
-- Badges with an icon and a colour (shared's BADGE_ICONS, one of the nine accents) or an uploaded picture, never both. A
-- built-in's name and look come from shared; only its description (null: its own words) and whether it's on are kept.
-- Staff and Years here are worked out from the account, never held. Names are unique within their list, in any case.
CREATE TABLE "badges" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "server_id" uuid REFERENCES "servers"("id") ON DELETE CASCADE,
  "builtin" text,
  "name" text NOT NULL,
  "description" text,
  "icon" text,
  "colour" text,
  "picture" text,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "badges_builtin_instance" CHECK ("builtin" IS NULL OR "server_id" IS NULL),
  CONSTRAINT "badges_builtin_kind" CHECK ("builtin" IS NULL OR "builtin" IN ('founder', 'bug_hunter', 'staff', 'years')),
  CONSTRAINT "badges_look" CHECK ("builtin" IS NOT NULL OR ("icon" IS NOT NULL AND "colour" IS NOT NULL AND "picture" IS NULL) OR ("icon" IS NULL AND "colour" IS NULL AND "picture" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "badges_builtin_idx" ON "badges" ("builtin") WHERE "builtin" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "badges_name_idx" ON "badges" (coalesce("server_id"::text, 'instance'), lower("name"));
--> statement-breakpoint
CREATE INDEX "badges_server_idx" ON "badges" ("server_id");
--> statement-breakpoint
-- Who holds a badge given by hand: when, by whom, and when they saw it on their dashboard. server_id is the badge's,
-- copied, so a server's badge goes with the membership on every path out (leaving, a kick, a ban, the account or the
-- server deleted): Postgres skips the membership key while server_id is null, so the instance's stay.
CREATE TABLE "badge_holders" (
  "badge_id" uuid NOT NULL REFERENCES "badges"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "server_id" uuid,
  "given_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "given_at" timestamp with time zone DEFAULT now() NOT NULL,
  "seen_at" timestamp with time zone,
  CONSTRAINT "badge_holders_pk" PRIMARY KEY ("badge_id", "user_id"),
  CONSTRAINT "badge_holders_member_fk" FOREIGN KEY ("user_id", "server_id") REFERENCES "server_members"("user_id", "server_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX "badge_holders_user_idx" ON "badge_holders" ("user_id");
--> statement-breakpoint
-- A holding's server_id is always its badge's: the database copies it on every write, whatever was sent, so the
-- membership key above always holds for a server's badge and never for the instance's.
CREATE FUNCTION badge_holders_server() RETURNS trigger AS $$
BEGIN
  NEW.server_id := (SELECT server_id FROM badges WHERE id = NEW.badge_id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER badge_holders_server BEFORE INSERT OR UPDATE OF badge_id, server_id ON "badge_holders" FOR EACH ROW EXECUTE FUNCTION badge_holders_server();
--> statement-breakpoint
-- A badge its holder keeps off their card (Profile → Your badges); Staff can't be while the role is held
CREATE TABLE "badge_hidden" (
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "badge_id" uuid NOT NULL REFERENCES "badges"("id") ON DELETE CASCADE,
  CONSTRAINT "badge_hidden_pk" PRIMARY KEY ("user_id", "badge_id")
);
--> statement-breakpoint
-- A server's badge that leaves its holder (taken away, or with the membership: leaving, a kick, a ban) takes their
-- "keep it off my card" with it, so coming back starts clean
CREATE FUNCTION badge_holders_unhide() RETURNS trigger AS $$
BEGIN
  IF OLD.server_id IS NOT NULL THEN
    DELETE FROM badge_hidden WHERE user_id = OLD.user_id AND badge_id = OLD.badge_id;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER badge_holders_unhide AFTER DELETE ON "badge_holders" FOR EACH ROW EXECUTE FUNCTION badge_holders_unhide();
--> statement-breakpoint
-- How many badges each server may make (Instance admin → Badges), read through the server.badges entitlement
ALTER TABLE "instance_settings" ADD COLUMN "server_badge_limit" integer DEFAULT 10 NOT NULL;
--> statement-breakpoint
INSERT INTO "badges" ("builtin", "name") VALUES ('founder', 'Founder'), ('bug_hunter', 'Bug hunter'), ('staff', 'Staff'), ('years', 'Years here');
