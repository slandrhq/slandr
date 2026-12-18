-- 0.9.18, part ten: a server's own theme. Themes uploaded for one server (Server settings → Theme): a package's
-- theme.json, checked as an Admin's install is, with its fonts in storage under themes/<id>/ beside the instance's.
-- Worn only in that server and offered nowhere else; they go with it.
CREATE TABLE "server_themes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "server_id" uuid NOT NULL REFERENCES "servers"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "theme" jsonb NOT NULL,
  "file_name" text,
  "bytes" integer DEFAULT 0 NOT NULL,
  "uploaded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "server_themes_server_idx" ON "server_themes" ("server_id");
--> statement-breakpoint
-- What a server wears: light, dark, midnight, instance:<id> (an Admin's install) or server:<id> (its own upload); null is
-- each member's own. The partner, of the other kind, is worn for members whose own theme is that kind.
ALTER TABLE "servers" ADD COLUMN "theme" text;
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "theme_partner" text;
--> statement-breakpoint
-- An Admin removed a server's theme (Instance admin → Themes): its name and the reason, which the server's moderators
-- see in Server settings → Theme until they pick another. Its own table, so nothing that sends a server's row sends it.
CREATE TABLE "server_theme_removals" (
  "server_id" uuid PRIMARY KEY NOT NULL REFERENCES "servers"("id") ON DELETE CASCADE,
  "theme_name" text NOT NULL,
  "reason" text,
  "removed_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- A member's Use my theme here, for that server: when they chose it (null: they see what it wears). It goes with the membership.
ALTER TABLE "server_members" ADD COLUMN "own_theme_at" timestamp with time zone;
--> statement-breakpoint
-- Use servers' themes (Appearance), on unless they turn it off.
ALTER TABLE "user" ADD COLUMN "use_server_themes" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
-- Instance admin → Themes: "Servers may upload their own", on by default. Off stops new uploads; those kept stay worn.
ALTER TABLE "instance_settings" ADD COLUMN "server_theme_uploads" boolean DEFAULT true NOT NULL;
