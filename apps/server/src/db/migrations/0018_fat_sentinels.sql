CREATE TABLE "instance_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"permissions" integer DEFAULT 0 NOT NULL,
	"position" integer NOT NULL,
	"builtin" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user" ALTER COLUMN "role" SET DEFAULT 'member';--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "instance_role_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "instance_roles_builtin_idx" ON "instance_roles" USING btree ("builtin");--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_instance_role_id_instance_roles_id_fk" FOREIGN KEY ("instance_role_id") REFERENCES "public"."instance_roles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Instance roles replace the fixed ranks. Seed Admin, Host and User with
-- what those ranks allowed (Admin: everything but Remove admins and
-- Unlimited servers; Host: Own servers), then move every account onto its
-- role. The Creator isn't a role.
INSERT INTO "instance_roles" ("name", "permissions", "position", "builtin") VALUES
  ('Admin', 32635, 2, 'admin'),
  ('Host', 64, 1, 'host'),
  ('User', 0, 0, 'user');--> statement-breakpoint
UPDATE "user" SET "instance_role_id" = r."id", "role" = 'member'
  FROM "instance_roles" r
  WHERE r."builtin" = "user"."role" AND "user"."role" IN ('admin', 'host', 'user');
