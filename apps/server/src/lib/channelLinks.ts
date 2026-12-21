/**
 * What names a channel, by foreign key, and what happens to it when the channel is deleted (lib/channelDeletion.ts).
 * The channel's row takes everything that names it along (or has the name set to null), in one statement, while whoever
 * posts in it or changes it waits. So whatever can grow is emptied first, some at a time, and the row goes only
 * once little of it is left. Every foreign key to `channels` is in one of these lists, and channel-links.test.mjs asks
 * the database's catalog whether one is missing: a new table that names a channel fails there until somebody says which
 * it is. (No imports here, so a test can read it.)
 */

/** Emptied before the row, and at most `left` of them go with it: what came since */
export const EMPTIED_FIRST: Record<string, { left: number }> = {
  // (with what hangs from them: HANGING_LEFT)
  'messages.channel_id': { left: 100 },
  'attachments.channel_id': { left: 100 },
  // (none at all would do, but people may go on making them: the deletion would then never end)
  // A page has versions and readers (HANGING_LEFT) and a discussion
  'pages.channel_id': { left: 3 },
  'held_messages.channel_id': { left: 100 },
  // Each has an account, deleted with it by a trigger (migration 0059)
  'webhooks.channel_id': { left: 2 },
  // Let go of (the name set to null, as the row's delete would), the row itself kept: people make these without end
  'message_forwards.source_channel_id': { left: 1_000 },
  'invites.channel_id': { left: 1_000 },
  'voice_invites.channel_id': { left: 1_000 },
  'call_reports.channel_id': { left: 1_000 },
  'server_events.channel_id': { left: 1_000 },
}

/** Reactions, votes, and places in a thread, of the messages that go with the row, and its pages' versions and readers: at most this many, all together */
export const HANGING_LEFT = 5_000
/** Emptied again and again because more keeps coming, a channel may keep this many times as much more each time round, up to the tenth */
export const ROUNDS_MOST = 10

/** Goes with the row, and why it can't be many */
export const GOES_WITH_THE_ROW: Record<string, string> = {
  'forum_posts.channel_id': 'one a message (a post is one), and those are emptied first',
  'forum_tags.channel_id': 'a forum has a limit of tags',
  'channel_overrides.channel_id': 'one a role (MAX_ROLES_PER_SERVER) and one a person let in by name',
  'channel_moderators.channel_id': 'one a moderator made by hand',
  'channel_reads.channel_id': 'one a person who can see it',
  'channel_notifications.channel_id': 'one a person who can see it',
  'gallery_views.channel_id': 'one a person who can see it',
  'voice_compact.channel_id': 'one a person who can see it',
  'servers.demo_help_channel_id': 'one a server',
  // Only a category has these, and its deletion is another path (routes/channels): its channels are let go of first
  'channels.parent_id': 'only a category: released first',
  'category_folds.category_id': 'only a category: one a person',
  // Only a DM or a group has these, and neither is deleted here
  'dm_participants.channel_id': 'only a DM',
  'e2ee_commits.channel_id': 'only a DM',
  'e2ee_epoch_keys.channel_id': 'only a DM',
  'e2ee_groups.channel_id': 'only a DM',
  'e2ee_sealed.channel_id': 'only a DM',
  'e2ee_signer_books.channel_id': 'only a DM',
  'e2ee_welcomes.channel_id': 'only a DM',
}
