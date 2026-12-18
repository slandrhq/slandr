export const SocketEvents = {
  // Connection
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',
  // Sent once the socket has joined its server rooms. Presence events are only
  // received from here on, so clients refresh member lists on it.
  SOCKET_READY: 'socket:ready',
  // Channels: a socket only receives a channel's events after joining it
  CHANNEL_JOIN: 'channel:join',
  CHANNEL_LEAVE: 'channel:leave',
  // Sent to the server's members: the channel list changed
  CHANNEL_CREATED: 'channel:created',
  CHANNEL_UPDATED: 'channel:updated',
  CHANNEL_DELETED: 'channel:deleted',
  // Sent to the server's members when a message is posted in one of its
  // channels (no content), so channels you don't have open can show unread
  CHANNEL_ACTIVITY: 'channel:activity',
  // Messages
  MESSAGE_SEND: 'message:send',
  MESSAGE_NEW: 'message:new',
  MESSAGE_EDIT: 'message:edit',
  MESSAGE_EDITED: 'message:edited',
  MESSAGE_DELETE: 'message:delete',
  MESSAGE_DELETED: 'message:deleted',
  // Many of one channel's messages deleted at once (0.9.21: an account deleted with everything it posted), to the app's
  // pages, `{ channelId, messages: [{ id, parentId }] }`; bots hear each as message:deleted
  MESSAGES_DELETED: 'messages:deleted',
  // Pinned, unpinned, or replies turned on or off (3.1)
  MESSAGE_PINNED: 'message:pinned',
  MESSAGE_REACTION: 'message:reaction',
  // Its sender took its link previews away (3.21)
  MESSAGE_PREVIEWS_HIDDEN: 'message:previewsHidden',
  // A message's pictures changed (0.9.18): its alt text, or whether it's Sensitive
  MESSAGE_FILES: 'message:files',
  // A video waiting its turn (0.9.19, part twelve), to its sender: its place in the queue, preparing, ready or failed
  // (VideoJobUpdate). Everyone else hears of a sent one's change through MESSAGE_FILES
  VIDEO_JOB: 'video:job',
  // Typing
  TYPING_START: 'typing:start',
  TYPING_STOP: 'typing:stop',
  TYPING_UPDATE: 'typing:update',
  // Presence
  // { userId, status: 'online' | 'away' | 'offline', lastActiveAt? } to
  // everyone who shares a server, a friendship or a DM with them
  PRESENCE_UPDATE: 'presence:update',
  // From a tab: no activity for IDLE_AFTER_MS, or activity again (sent at
  // most once a minute while someone is active)
  PRESENCE_IDLE: 'presence:idle',
  PRESENCE_ACTIVE: 'presence:active',
  // Your friends, requests or blocked list changed (2.4): reload them
  FRIENDS_CHANGED: 'friends:changed',
  // A conversation you're in started, changed (a group renamed, people
  // added or removed) or you left it, or you muted, closed or reopened one
  // on another device (0.9.18): reload your DM list
  DMS_CHANGED: 'dms:changed',
  // Where you've read to moved on purpose (0.9.18): a message marked unread, or a whole server marked as read, on
  // any of your devices (a ReadsChanged, to you). Ask for the unread marks and counts again.
  READS_CHANGED: 'reads:changed',
  // Something worth telling you about (a message, per your notification
  // level): sent only to you
  NOTIFICATION: 'notification',
  // Someone's public profile (name, avatar) changed; sent to everyone who
  // shares a server with them
  USER_UPDATED: 'user:updated',
  // Server membership, sent to the server's members
  MEMBER_JOINED: 'member:joined',
  MEMBER_LEFT: 'member:left',
  // Someone's visibility in the server changed (deactivated, reactivated):
  // members refetch the list
  MEMBERS_CHANGED: 'members:changed',
  // The server itself changed (renamed, described) or is gone
  SERVER_UPDATED: 'server:updated',
  SERVER_DELETED: 'server:deleted',
  // An ownership transfer you're part of changed (sent to both people)
  TRANSFER_UPDATED: 'transfer:updated',
  // A server's roles, their permissions or who holds them changed; sent to
  // the server's members, who refetch what they show
  ROLES_UPDATED: 'roles:updated',
  // How many forgot-password requests are waiting (1.4); sent to the
  // Creator's and Admins' connections
  RESET_REQUESTS_CHANGED: 'resetRequests:changed',
  // You confirmed your email (sent to your own connections)
  EMAIL_VERIFIED: 'email:verified',
  // The instance's public info changed (name, registration, email,
  // verification); sent to everyone connected
  INSTANCE_UPDATED: 'instance:updated',
  // You read or accepted About <instance> (0.7.2), on another tab or device
  ABOUT_READ: 'about:read',
  // Something to tell you once (3.50: your report was reviewed), a
  // UserNotice, sent to your own connections
  USER_NOTICE: 'user:notice',
  // A server's safety changed: lockdown on or off, slow mode, the new-member
  // wait (sent to the server's members), or your own timeout (to you)
  SERVER_SAFETY: 'server:safety',
  // A server's onboarding changed (0.7.3), or your standing with it (to you)
  SERVER_ONBOARDING: 'server:onboarding',
  // Reports waiting changed: moderators refetch their queue and badge
  // (sent to the server's moderators, or to Instance admin)
  REPORTS_CHANGED: 'reports:changed',
  // A message of yours is held for a moderator, or one was answered (0.9.12): your tabs fetch the channel's held messages again
  HELD_CHANGED: 'held:changed',
  // You were removed or banned from a server (sent to your own connections)
  SERVER_REMOVED: 'server:removed',
  // Your instance role or its permissions changed: refetch your instance
  // access (sent to the account, or to everyone when a role is edited)
  INSTANCE_ACCESS_CHANGED: 'instance:access',
  // Which channels exist for you changed (a channel went private, or who can
  // see it did): refetch the server's channel list. Sent to the server.
  CHANNELS_CHANGED: 'channels:changed',
  // A forum's post was made, changed (renamed, retagged, locked, closed, pinned) or deleted (0.9.11):
  // { channelId, postId, kind }, sent to the channel; its list is read again
  FORUM_POST: 'forum:post',
  // A server's events changed (0.9.11: one was made, changed, cancelled, started, or someone marked it):
  // { serverId }, sent to the server; the list is read again
  EVENTS_CHANGED: 'events:changed',
  // Someone in your call played a soundboard sound (0.9.11): { channelId, userId, sound }; each person's own app plays it
  VOICE_SOUND: 'voice:sound',
  // A stage went live, ended, or its topic, speakers or raised hands changed (0.9.11):
  // { serverId, channelId, stage }, sent to everyone who can see the channel
  STAGE_UPDATED: 'stage:updated',
  // A thread was locked or unlocked (0.9.11, Manage threads): { channelId, parentId, locked }, sent to the channel
  THREAD_LOCKED: 'thread:locked',
  // A thread's replies changed (count, latest): sent to the channel, with
  // who takes part so their "N replies" can show it's unseen
  THREAD_UPDATED: 'thread:updated',
  // A reply in a thread you follow, anywhere in a server ({ serverId,
  // channelId, parentId }): sent to each follower but its author, so the
  // Threads button can show a dot (0.7.0)
  THREAD_ACTIVITY: 'thread:activity',
  // Pages (0.7.4), sent to the channel: a page was created or saved (a
  // PageSummary, { channelId, page }), deleted ({ channelId, pageId }),
  // reordered ({ channelId, pageIds }), or someone started or stopped
  // editing it ({ channelId, pageId, lock: PageLock | null })
  PAGE_UPDATED: 'page:updated',
  PAGE_DELETED: 'page:deleted',
  PAGES_REORDERED: 'pages:reordered',
  PAGE_LOCK: 'page:lock',
  // You folded or unfolded a category on another device (0.7.5): { serverId, categoryId, folded }
  CATEGORY_FOLDED: 'category:folded',
  // A voice channel shown as avatars only, or as a list, on another of your devices (0.7.7)
  VOICE_COMPACT: 'voice:compact',
  // Your servers in a new order, from another of your devices (0.7.7)
  SERVERS_ORDER: 'servers:order',
  // Someone's profile in a server changed: nickname, avatar, banner, About (0.7.7)
  MEMBER_PROFILE: 'member:profile',
  // A server's emoji were added, renamed or removed (0.7.7): fetch them again
  EMOJI_CHANGED: 'emoji:changed',
  // Your notification settings for a server or channel changed on another device (0.7.5)
  NOTIFICATIONS_CHANGED: 'notifications:changed',
  // A poll's votes changed, or it ended (0.7.5): { channelId, pollId, messageId };
  // each person fetches it again, since results depend on who's looking
  POLL_UPDATED: 'poll:updated',
  // Voice: someone joined or left a voice channel (a VoiceParticipant), sent
  // to everyone who can see the channel
  VOICE_JOIN: 'voice:join',
  VOICE_LEAVE: 'voice:leave',
  // Someone in voice muted or deafened themselves (a VoiceParticipant)
  VOICE_STATE_UPDATE: 'voice:state_update',
  // Client -> server: your own mute and deafen (VoiceSelfState)
  VOICE_STATE: 'voice:state',
  // Client -> server: whose screen share you're watching in your call, or nobody's ({ userId } or { userId: null })
  VOICE_WATCH: 'voice:watch',
  // To the person sharing alone: who is watching their share (VoiceWatchers)
  VOICE_WATCHERS: 'voice:watchers',
  // A moderator acted on you in a call, or you lost access to it (VoiceModerated)
  VOICE_MODERATED: 'voice:moderated',
  // To you alone (0.10.0, K7): the server took down your camera or screen share, which said it sent more than the call
  // allows, or took you out of the call for a second time (VoiceVideoLimit)
  VOICE_VIDEO_LIMIT: 'voice:video_limit',
  // Someone invited you to their call (VoiceInviteToast)
  VOICE_INVITE: 'voice:invite',
  // The invitations to a channel's call ended: it emptied ({ channelId, endedAt })
  VOICE_INVITES_ENDED: 'voice:invites_ended',
  // To your own connections (0.9.16): a tab or device of yours just asked to join a call ({ tab }); any other tab still
  // in a call, or trying to get back into one, lets it go: you joined from somewhere else
  VOICE_TAB: 'voice:tab',
  // A server's settings locks changed (0.9.0): { serverId }, or { serverId: null }
  // for every server; reload the server's access (which carries its locks)
  SERVER_LOCKS: 'server:locks',
  // A server's calls changed (0.9.0): what they use of the server's and the
  // instance's limits (VoiceCapacity), to the server's members
  VOICE_CAPACITY: 'voice:capacity',
  // People talking at once (0.9.18, part seven): a voice channel's places and line changed (VoiceTalkState), to everyone
  // who can see it; you unmuted in a channel at its number and stay muted (VoiceHeld, to you); your new-member wait
  // ended in your call (VoiceWaitOver, to you); who in your call is in the new-member wait ({ channelId, waiting:
  // { userId: until | null } }), to the moderators in it and to nobody else
  VOICE_TALK: 'voice:talk',
  VOICE_HELD: 'voice:held',
  VOICE_WAIT_OVER: 'voice:wait_over',
  VOICE_WAITS: 'voice:waits',
  // People in one call (0.9.18, slice 7b): you reached a call already at its number of people and were taken out (VoiceFull, to you)
  VOICE_FULL: 'voice:full',
  // Home's cards (0.9.14): your order and the cards you pushed away changed on another device ({ homeCards }, to you)
  HOME_CARDS: 'home:cards',
  // Something Instance health shows changed (0.9.14: a lockdown or raid alert anywhere); no details, sent to Instance
  // admin's room: each admin asks GET /api/instance/health again and is answered only what is theirs to see
  INSTANCE_HEALTH: 'instance:health',
  // A call problem was reported, read or deleted (0.9.16). No details, sent to whoever holds Manage access (with
  // instance:health): they ask GET /api/instance/call-reports again (the count beside Call reports, the page if open)
  CALL_REPORTS_CHANGED: 'call-reports:changed',
  // A problem was reported, read or deleted (0.9.19, part eleven), as call-reports:changed: they ask
  // GET /api/instance/problem-reports again (the count beside Problem reports, the page if open)
  PROBLEM_REPORTS_CHANGED: 'problem-reports:changed',
  // How the Host role spreads (0.9.20): a request to host was made, answered or withdrawn, or the ways changed ({ open },
  // to whoever holds Manage users or Manage access): the count beside Hosting, and the page if it's open
  HOSTING_CHANGED: 'hosting:changed',
  // Your own side of it changed (to you): your request answered, Host earned, a host invite counted; Home's line,
  // Profile and the + ask GET /api/users/me/hosting again
  HOSTING_MINE: 'hosting:mine',
  // The themes this instance offers changed (0.9.14): one installed, turned on or off, removed, or the order changed.
  // No details, sent to everyone connected: an open Appearance page or Home's Themes card asks GET /api/themes again
  THEMES_CHANGED: 'themes:changed',
  // A server's own theme (0.9.18, part ten): what it wears changed, a theme it uploaded was replaced or removed, or an
  // Admin removed it ({ serverId }, to its room): members ask GET /api/users/me/server-themes again, and an open Theme
  // page reloads
  SERVER_THEME: 'server:theme',
  // Your Use servers' themes or a server's Use my theme here changed on another device ({}, to you)
  SERVER_THEMES_MINE: 'server-themes:mine',
  // The app's language chosen on another tab or device (0.9.20): { language }, to the account's own room
  LANGUAGE_MINE: 'language:mine',
  // One of the instance's own jobs changed (0.9.18, lib/jobs.ts: measuring or cleaning the disk, a backup, an operation
  // on the host): { job: JobView }, to whoever may read its lane (Manage storage's room for storage, the Creator's for
  // backups and the host)
  JOB_UPDATED: 'job:updated',
  // Calls in DMs and groups (0.9.18, part two). dmcall:state (DmCallState): a call in a conversation started, changed
  // (who's still being rung) or ended, to its people. dmcall:ring (DmCallRing): to every app and device of someone
  // being rung. dmcall:ring_ended (DmCallRingEnded): stop ringing there. friends:call (FriendCall): a friend is in a
  // call in a DM or a group now, or not, never with whom
  DM_CALL: 'dmcall:state',
  DM_CALL_RING: 'dmcall:ring',
  DM_CALL_RING_ENDED: 'dmcall:ring_ended',
  FRIEND_CALL: 'friends:call',
  // Badges (0.9.19, part nine): a list of badges changed, or who holds some ({ serverId, userIds? }: BadgesChanged, ids
  // only, never a name). The instance's to everyone (a list) or to the people and their servers' rooms (giving and
  // taking); a server's to its room. Ask for the badges you show again.
  BADGES_CHANGED: 'badges:changed',
  // Errors
  ERROR: 'error',
} as const

export type SocketEvent = (typeof SocketEvents)[keyof typeof SocketEvents]
