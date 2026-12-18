-- 0.9.18, part six: each person's own way with a conversation. Muted until then (a far-off time is until they turn it
-- back on): no notification, sound or push from it, and it doesn't count toward the badge. Closed: off their list until
-- someone writes in it after this, or they open it again.
ALTER TABLE "dm_participants" ADD COLUMN "muted_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "dm_participants" ADD COLUMN "closed_at" timestamp with time zone;
