-- 0.10.0 (F9b, canBePicked; F9-D3): a role people pick for themselves no longer holds Manage nicknames
-- (1 << 25) or Manage emoji, GIFs and sounds (1 << 23). Pickable roles holding either stop being pickable; whoever
-- picked one keeps it (the Principal can take it from Roles).
UPDATE "roles" SET "pickable" = false WHERE "pickable" AND ("permissions" & 41943040) <> 0;--> statement-breakpoint
-- 0.10.0 (F9b, W2-9; F9-D2): a ban made by an instance Admin looking in as a moderator is marked, so only the Principal
-- or a look changes or lifts it. Until now only the audit log's member.ban row said so (details.byAdmin): a living
-- account's ban takes the newest such row for its server and person; a deleted account's (its audit rows lost their
-- person) the row by the same maker, in the same server, nearest its time and within five seconds. Unmatched stay
-- unmarked and are ranked by their maker. A constant default: no table rewrite.
ALTER TABLE "server_bans" ADD COLUMN "by_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kept_bans" ADD COLUMN "by_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "server_bans" b SET "by_admin" = true WHERE (
  SELECT a."details"->>'byAdmin' FROM "audit_log" a
  WHERE a."action" = 'member.ban' AND a."server_id" = b."server_id" AND a."target_user_id" = b."user_id"
  ORDER BY a."created_at" DESC LIMIT 1
) = 'true';--> statement-breakpoint
UPDATE "kept_bans" k SET "by_admin" = true WHERE k."server_id" IS NOT NULL AND k."banned_by_id" IS NOT NULL AND (
  SELECT a."details"->>'byAdmin' FROM "audit_log" a
  WHERE a."action" = 'member.ban' AND a."server_id" = k."server_id" AND a."actor_id" = k."banned_by_id"
    AND a."created_at" BETWEEN k."banned_at" - interval '5 seconds' AND k."banned_at" + interval '5 seconds'
  ORDER BY abs(extract(epoch FROM a."created_at" - k."banned_at")) LIMIT 1
) = 'true';
