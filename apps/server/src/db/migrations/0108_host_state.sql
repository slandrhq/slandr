-- 0.9.18: what the host helper (deploy/helper.sh) last said of the machine, for Instance admin → Health and Home's
-- Instance health card. One row, written by the server as it reads the helper's answers (lib/hostHelper.ts): the
-- helper's version and what it knows of the checkout (the release tag, whether it was changed, the registry) at its
-- last ping, doctor's checks and when, and the newest release it found (check-release, with updating, later).
CREATE TABLE "host_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"helper_version" text,
	"helper" jsonb,
	"last_ping_at" timestamp with time zone,
	"doctor" jsonb,
	"doctor_at" timestamp with time zone,
	"latest_tag" text,
	"latest_tag_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "host_state_one_row" CHECK ("id" = 1)
);
--> statement-breakpoint
INSERT INTO "host_state" ("id") VALUES (1) ON CONFLICT DO NOTHING;
