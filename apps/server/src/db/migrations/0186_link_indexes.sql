-- 1.0.1: an index leading with every foreign key that had none. Deleting a row makes Postgres look for the rows that point
-- at it, once per deleted row and per foreign key, and without the index each look reads the whole table: an account, a
-- bot or a webhook deleted read every message on the instance twice, a message everyone's place in every thread, a channel
-- every file and every read mark. Partial where the column can be empty, so a column that's almost always empty
-- (messages.pinned_by) costs a new row nothing. foreign-key-indexes.test.mjs fails when a new foreign key has none.
-- 1.1.0 made the same indexes first, in two migrations (0179: those that point at channels, roles and servers, and four
-- more; 0185: the rest), and the schema files mark each index by the one it came from. 1.0.x can't carry those two: the
-- migrator passes over any migration dated before the last it ran, so a 1.0.x that had them would never be given 1.1.0's
-- 0173 and the others dated before them. So this one, dated between 0184 and 0173, makes them all, by the same names,
-- columns and conditions, but for servers.moving_in_by's, a column 1.0.x doesn't have. IF NOT EXISTS in all three:
-- whichever an instance meets first makes them, and the later ones find them made.
-- Plain CREATE INDEX: migrations run in one transaction, before the server starts. Each table is read once for each index
-- it gets, so the update takes longer where there are millions of messages. It changes no row.
CREATE INDEX IF NOT EXISTS "attachments_channel_idx" ON "attachments" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "call_reports_channel_idx" ON "call_reports" USING btree ("channel_id") WHERE channel_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "category_folds_category_idx" ON "category_folds" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_notifications_channel_idx" ON "channel_notifications" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_reads_channel_idx" ON "channel_reads" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "e2ee_epoch_keys_channel_idx" ON "e2ee_epoch_keys" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "e2ee_signer_books_channel_idx" ON "e2ee_signer_books" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gallery_views_channel_idx" ON "gallery_views" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "held_messages_channel_idx" ON "held_messages" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invites_channel_idx" ON "invites" USING btree ("channel_id") WHERE channel_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_forwards_source_channel_idx" ON "message_forwards" USING btree ("source_channel_id") WHERE source_channel_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_events_channel_idx" ON "server_events" USING btree ("channel_id") WHERE channel_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servers_demo_help_channel_idx" ON "servers" USING btree ("demo_help_channel_id") WHERE demo_help_channel_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_compact_channel_idx" ON "voice_compact" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_invites_channel_idx" ON "voice_invites" USING btree ("channel_id") WHERE channel_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_roles_role_idx" ON "member_roles" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ownership_transfers_keep_role_idx" ON "ownership_transfers" USING btree ("keep_role_id") WHERE keep_role_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "admin_views_server_idx" ON "admin_views" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "held_joins_server_idx" ON "held_joins" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invites_server_idx" ON "invites" USING btree ("server_id") WHERE server_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_settings_server_idx" ON "notification_settings" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ownership_transfers_server_idx" ON "ownership_transfers" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_gifs_server_idx" ON "server_gifs" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_invites_server_idx" ON "voice_invites" USING btree ("server_id") WHERE server_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhooks_server_idx" ON "webhooks" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_user_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servers_owner_idx" ON "servers" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servers_locked_down_by_idx" ON "servers" USING btree ("locked_down_by") WHERE locked_down_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servers_public_decided_by_idx" ON "servers" USING btree ("public_decided_by") WHERE public_decided_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachments_uploader_idx" ON "attachments" USING btree ("uploader_id") WHERE uploader_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_actor_idx" ON "audit_log" USING btree ("actor_id") WHERE actor_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "badge_holders_given_by_idx" ON "badge_holders" USING btree ("given_by") WHERE given_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "badges_created_by_idx" ON "badges" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ban_matches_banned_user_idx" ON "ban_matches" USING btree ("banned_user_id") WHERE banned_user_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ban_matches_handled_by_idx" ON "ban_matches" USING btree ("handled_by_id") WHERE handled_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ban_signals_user_idx" ON "ban_signals" USING btree ("user_id") WHERE user_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blocks_blocked_idx" ON "blocks" USING btree ("blocked_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_tokens_bot_idx" ON "bot_tokens" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_moderators_user_idx" ON "channel_moderators" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channels_owner_idx" ON "channels" USING btree ("owner_id") WHERE owner_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dm_participants_user_idx" ON "dm_participants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "e2ee_sealed_author_idx" ON "e2ee_sealed" USING btree ("author_id") WHERE author_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "filters_created_by_idx" ON "filters" USING btree ("created_by_id") WHERE created_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_posts_closed_by_idx" ON "forum_posts" USING btree ("closed_by") WHERE closed_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friend_requests_to_idx" ON "friend_requests" USING btree ("to_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friends_friend_idx" ON "friends" USING btree ("friend_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "held_messages_handled_by_idx" ON "held_messages" USING btree ("handled_by_id") WHERE handled_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "host_grants_ended_by_idx" ON "host_grants" USING btree ("ended_by_id") WHERE ended_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "host_requests_answered_by_idx" ON "host_requests" USING btree ("answered_by_id") WHERE answered_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "host_requests_user_idx" ON "host_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_bans_banned_by_idx" ON "instance_bans" USING btree ("banned_by_id") WHERE banned_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_bans_kept_by_idx" ON "instance_bans" USING btree ("kept_by_id") WHERE kept_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_document_revisions_saved_by_idx" ON "instance_document_revisions" USING btree ("saved_by") WHERE saved_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_jobs_requested_by_idx" ON "instance_jobs" USING btree ("requested_by") WHERE requested_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_themes_installed_by_idx" ON "instance_themes" USING btree ("installed_by") WHERE installed_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invites_created_by_idx" ON "invites" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kept_bans_banned_by_idx" ON "kept_bans" USING btree ("banned_by_id") WHERE banned_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kept_bans_kept_by_idx" ON "kept_bans" USING btree ("kept_by_id") WHERE kept_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mail_server_proposals_proposed_by_idx" ON "mail_server_proposals" USING btree ("proposed_by_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_forwards_author_idx" ON "message_forwards" USING btree ("author_id") WHERE author_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_pinned_by_idx" ON "messages" USING btree ("pinned_by") WHERE pinned_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_thread_locked_by_idx" ON "messages" USING btree ("thread_locked_by") WHERE thread_locked_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outgoing_webhooks_created_by_idx" ON "outgoing_webhooks" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ownership_transfers_from_user_idx" ON "ownership_transfers" USING btree ("from_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ownership_transfers_to_user_idx" ON "ownership_transfers" USING btree ("to_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pages_created_by_idx" ON "pages" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pages_locked_by_idx" ON "pages" USING btree ("locked_by") WHERE locked_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pages_updated_by_idx" ON "pages" USING btree ("updated_by") WHERE updated_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "password_reset_requests_handled_by_idx" ON "password_reset_requests" USING btree ("handled_by_id") WHERE handled_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "password_reset_requests_user_idx" ON "password_reset_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_reporters_reporter_idx" ON "report_reporters" USING btree ("reporter_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reports_handled_by_idx" ON "reports" USING btree ("handled_by_id") WHERE handled_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reports_passed_up_by_idx" ON "reports" USING btree ("passed_up_by_id") WHERE passed_up_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reports_target_user_idx" ON "reports" USING btree ("target_user_id") WHERE target_user_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "saved_gifs_user_idx" ON "saved_gifs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_bans_banned_by_idx" ON "server_bans" USING btree ("banned_by_id") WHERE banned_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_bans_kept_by_idx" ON "server_bans" USING btree ("kept_by_id") WHERE kept_by_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_emoji_created_by_idx" ON "server_emoji" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_event_interest_user_idx" ON "server_event_interest" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_events_created_by_idx" ON "server_events" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_gifs_created_by_idx" ON "server_gifs" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_sounds_created_by_idx" ON "server_sounds" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_theme_removals_removed_by_idx" ON "server_theme_removals" USING btree ("removed_by") WHERE removed_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_themes_uploaded_by_idx" ON "server_themes" USING btree ("uploaded_by") WHERE uploaded_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_tours_uploaded_by_idx" ON "server_tours" USING btree ("uploaded_by") WHERE uploaded_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "setting_locks_locked_by_idx" ON "setting_locks" USING btree ("locked_by") WHERE locked_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "video_jobs_owner_any_idx" ON "video_jobs" USING btree ("owner_id") WHERE owner_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_invites_invitee_idx" ON "voice_invites" USING btree ("invitee_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_invites_inviter_idx" ON "voice_invites" USING btree ("inviter_id") WHERE inviter_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhooks_created_by_idx" ON "webhooks" USING btree ("created_by") WHERE created_by is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhooks_user_idx" ON "webhooks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pages_thread_root_idx" ON "pages" USING btree ("thread_root_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reports_message_idx" ON "reports" USING btree ("message_id") WHERE message_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "thread_follows_parent_idx" ON "thread_follows" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "thread_reads_parent_idx" ON "thread_reads" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "badge_hidden_badge_idx" ON "badge_hidden" USING btree ("badge_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "e2ee_welcomes_device_idx" ON "e2ee_welcomes" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachments_held_idx" ON "attachments" USING btree ("held_id") WHERE held_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instance_backups_job_idx" ON "instance_backups" USING btree ("job_id") WHERE job_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_instance_role_idx" ON "user" USING btree ("instance_role_id") WHERE instance_role_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "host_grants_ended_from_role_idx" ON "host_grants" USING btree ("ended_from_role_id") WHERE ended_from_role_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "host_grants_ended_to_role_idx" ON "host_grants" USING btree ("ended_to_role_id") WHERE ended_to_role_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "held_joins_invite_idx" ON "held_joins" USING btree ("invite_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "host_invite_counts_invite_idx" ON "host_invite_counts" USING btree ("invite_id") WHERE invite_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ban_matches_kept_ban_idx" ON "ban_matches" USING btree ("kept_ban_id") WHERE kept_ban_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "page_reads_page_idx" ON "page_reads" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_subscriptions_session_idx" ON "push_subscriptions" USING btree ("session_id");
