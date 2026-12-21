-- 1.0.x: a server's channels, a category's, and a server's roles found by index. Before this, `channels` had only its
-- primary key and the DM key, so every read or write that named a server's channels (the channel list, a new channel's
-- place, a server's deletion) or a category's (its synced channels, its privacy, its deletion) read every channel on
-- the instance, DMs included; and `roles` had only its primary key and the partial seeded key, so a server's roles (its
-- role list, a category's privacy, its @everyone on every message sent) were found by reading up to every role on the
-- instance. Plain CREATE INDEX: migrations run in one transaction, before the server starts. Neither channels index
-- holds `position`, so a reorder Postgres writes in place (a HOT update) adds no index entry; one it can't, and a move
-- between categories (which changes `parent_id`), do. It changes no row.
CREATE INDEX "channels_server_idx" ON "channels" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX "channels_parent_idx" ON "channels" USING btree ("parent_id") WHERE parent_id is not null;--> statement-breakpoint
CREATE INDEX "roles_server_idx" ON "roles" USING btree ("server_id");
