-- 0.9.11, Discord parity: nine permissions (bits 26 to 34). Nothing changes for a server that exists:
-- each new one goes to every role that held the permission it stood under, and into every channel
-- and category override where that one was allowed or denied (upgradePermissions in @slandr/shared
-- is the same rule, for archives made before this).
-- A channel's type is compared as text: on a new database every migration runs in one transaction, and
-- Postgres won't compare against an enum value ('pages', 'category') added earlier in that same transaction.
--   Time out members (67108864)            <- Kick members (8192)
--   Add reactions (134217728)              <- Send messages (2)
--   Send messages in threads (268435456)   <- Send messages (2)
--   Manage threads (536870912)             <- Manage messages (8)
--   Manage stage (1073741824)              <- Mute others (256) and Move members (524288), both
--   Request to speak (2147483648)          <- Speak (128)
--   Create events (4294967296), Manage events (8589934592) <- Manage channels (1024)
--   Use soundboard (17179869184)           <- Speak (128)
UPDATE "roles" SET "permissions" = "permissions"
  | (CASE WHEN "permissions" & 8192 <> 0 THEN 67108864 ELSE 0 END)
  | (CASE WHEN "permissions" & 2 <> 0 THEN 134217728 + 268435456 ELSE 0 END)
  | (CASE WHEN "permissions" & 8 <> 0 THEN 536870912 ELSE 0 END)
  | (CASE WHEN "permissions" & 256 <> 0 AND "permissions" & 524288 <> 0 THEN 1073741824 ELSE 0 END)
  | (CASE WHEN "permissions" & 128 <> 0 THEN 2147483648 + 17179869184 ELSE 0 END)
  | (CASE WHEN "permissions" & 1024 <> 0 THEN 4294967296 + 8589934592 ELSE 0 END);
--> statement-breakpoint
-- A text channel's or a category's overrides: reactions and thread replies follow Send messages, Manage threads follows Manage messages.
UPDATE "channel_overrides" o SET
  "allow" = o."allow" | (CASE WHEN o."allow" & 2 <> 0 THEN 134217728 + 268435456 ELSE 0 END) | (CASE WHEN o."allow" & 8 <> 0 THEN 536870912 ELSE 0 END),
  "deny" = o."deny" | (CASE WHEN o."deny" & 2 <> 0 THEN 134217728 + 268435456 ELSE 0 END) | (CASE WHEN o."deny" & 8 <> 0 THEN 536870912 ELSE 0 END)
FROM "channels" c WHERE c."id" = o."channel_id" AND c."type"::text IN ('text', 'category');
--> statement-breakpoint
-- A pages channel's: reactions on its discussions follow Send messages.
UPDATE "channel_overrides" o SET
  "allow" = o."allow" | (CASE WHEN o."allow" & 2 <> 0 THEN 134217728 ELSE 0 END),
  "deny" = o."deny" | (CASE WHEN o."deny" & 2 <> 0 THEN 134217728 ELSE 0 END)
FROM "channels" c WHERE c."id" = o."channel_id" AND c."type"::text = 'pages';
--> statement-breakpoint
-- A voice channel's or a category's: the soundboard follows Speak.
UPDATE "channel_overrides" o SET
  "allow" = o."allow" | (CASE WHEN o."allow" & 128 <> 0 THEN 17179869184 ELSE 0 END),
  "deny" = o."deny" | (CASE WHEN o."deny" & 128 <> 0 THEN 17179869184 ELSE 0 END)
FROM "channels" c WHERE c."id" = o."channel_id" AND c."type"::text IN ('voice', 'video', 'category');
--> statement-breakpoint
-- A category's: raising a hand in a stage it holds follows Speak.
UPDATE "channel_overrides" o SET
  "allow" = o."allow" | (CASE WHEN o."allow" & 128 <> 0 THEN 2147483648 ELSE 0 END),
  "deny" = o."deny" | (CASE WHEN o."deny" & 128 <> 0 THEN 2147483648 ELSE 0 END)
FROM "channels" c WHERE c."id" = o."channel_id" AND c."type"::text = 'category';
