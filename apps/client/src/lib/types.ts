import type { BannerDesign, ServerLocks, CustomStatus, ForumLayout, ForumPostInfo, ForumSort, ForwardInfo, GalleryView } from '@slandr/shared'
import type { Poll } from '@slandr/shared'
import type { AttachmentInfo, GroupEvent, Presence, ReactionSummary, SealedPollBody } from '@slandr/shared'
// Shapes of the API's JSON responses (dates arrive as ISO strings).
import type { VoiceInviteInfo } from '@slandr/shared'

export interface ServerSummary {
  id: string
  name: string
  description: string | null
  iconUrl: string | null
  // A made icon (4.1): its color and letters, and whether it or the image shows
  iconColor?: string | null
  iconLabel?: string | null
  iconStyle?: 'made' | 'upload' | null
  ownerId: string
  // What it calls its owner (0.9.20): null is "Principal", in your language (lib/ownerTitle.ts)
  ownerTitle?: string | null
  createdAt: string
  // Posting needs a confirmed email (only while the instance allows it)
  requireVerifiedEmail?: boolean
  // Its banner (0.9.18), and whether it heads the channel list and a phone's channel drawer
  bannerUrl?: string | null
  bannerInApp?: boolean
  // Its banner made in the app (0.9.21), drawn where there's no uploaded one
  bannerDesign?: BannerDesign | null
  // A demo server (0.9.19), marked by an instance admin: the Demo tag beside its name; and its help channel, where its demo
  // accounts' cards say a real person answers (null: their generic words)
  demoAt?: string | null
  demoHelpChannelId?: string | null
  // Not a member: you're looking in as an instance Admin (6.3)
  adminView?: 'view' | 'moderate' | null
  // Home's "Your servers" (2.1): members, your highest role, anything unread
  memberCount?: number
  myRole?: string | null
  unread?: boolean
  // Messages there that mention you, unread (the count on Home's rail)
  mentions?: number
}

export interface Channel {
  id: string
  serverId: string
  name: string
  // 'forum' and 'stage' since 0.9.11
  type: 'text' | 'voice' | 'video' | 'pages' | 'category' | 'forum' | 'stage'
  topic: string | null
  position: number
  // Someone else posted since you last had it open (channel list only)
  unread?: boolean
  // When you last had it open (channel list only): the "New" divider goes after it
  lastReadAt?: string
  createdAt?: string
  // Someone mentioned you since then (channel list only)
  mentioned?: boolean
  // Only those let in can see it (4.1)
  isPrivate?: boolean
  // Age-restricted (0.9.12), and (channel list only) closed to you until you say you're 18 or older: still to be asked, or answered no
  ageRestricted?: boolean
  gated?: 'ask' | 'no'
  // You moderate it: delete anyone's messages here (channel list only)
  moderator?: boolean
  // A voice channel's limit on people at once; null is none
  memberLimit?: number | null
  // People talking at once (0.9.18, part seven): a voice channel's own number, 2 to 10 (null: off, the instance's ceiling holds)
  talkLimit?: number | null
  // Slow mode (4.9): seconds between each person's messages (0: off)
  slowModeSeconds?: number
  // Categories (0.7.5): the one it's in (none: above them all), whether it
  // follows that category's permissions, and (a category) folded by you
  parentId?: string | null
  permissionsSynced?: boolean
  folded?: boolean
  // (a voice channel) its people shown as avatars only, by you (0.7.7)
  compact?: boolean
  // A forum (0.9.11): whether every post needs a tag, and how its list starts out
  forumRequireTag?: boolean
  forumSort?: ForumSort
  // Its layout, and where a gallery's view starts (0.9.18)
  forumLayout?: ForumLayout
  forumGalleryView?: GalleryView
  // What you may do here (0.9.11, channel list only): your roles' permissions with the channel's own on top, as a decimal string
  permissions?: string
}

// GET /api/servers/:serverId/me: what you can do in a server
export interface ServerAccess {
  isOwner: boolean
  // 64-bit, as a decimal string (0.7.5)
  permissions: string
  // Position of your highest role; null for the owner (outranks every role)
  rank: number | null
  // Looking in as an instance Admin rather than as a member
  adminView?: 'view' | 'moderate' | null
  // Settings locked by an instance Admin (0.9.0)
  locks?: ServerLocks
  // People talking at once (0.9.18, part seven): the instance's ceiling for one channel
  talkingCeiling?: number
  // People in one call (0.9.18, slice 7b): the instance's ceiling for any one call, which a channel's own stays under
  channelPeopleCeiling?: number
}

export interface Member {
  id: string
  name: string
  image: string | null
  joinedAt: string
  online: boolean
  // Away (5.11) and when they were last active
  status?: Presence
  lastActiveAt?: string | null
  // The server's owner (shown as its Principal)
  isOwner: boolean
  // Highest role above @everyone, if any
  role: { id: string; name: string; position: number } | null
  // Every role they hold above @everyone, highest first
  roleIds?: string[]
  // Color of their highest colored role; names show in it
  color: string | null
  // Their Appearance accent, which colors their profile card (3.5)
  accent?: string | null
  // Their custom status (0.7.7), while they're seen online or away
  customStatus?: CustomStatus | null
  // Their profile in this server (0.7.7): name is their nickname when they
  // have one, accountName the account's; bio, banner and its color are the
  // server's own or the account's.
  accountName?: string
  nickname?: string | null
  bio?: string | null
  banner?: string | null
  bannerColor?: string | null
  // A banner made in the app (0.9.21), the server's own or the account's; a picture wins over it
  bannerDesign?: BannerDesign | null
  // A bot (0.8.0)
  bot?: boolean
  // A demo account (0.9.19): the demo picture, its own group in the members list, never online
  demo?: boolean
}

// A profile in one server (0.7.7), as GET/PUT /api/servers/:id/profiles/… return it
export interface ServerProfile {
  id: string
  name: string
  image: string | null
  banner: string | null
  bannerColor: string | null
  // A banner made in the app (0.9.21)
  bannerDesign?: BannerDesign | null
  bio: string | null
  accountName: string
  // What they set here themselves (null: the account's); only for your own
  own?: { nickname: string | null; avatar: string | null; banner: string | null; bannerColor: string | null; bannerDesign?: BannerDesign | null; bio: string | null }
}

// GET /api/servers/:serverId/roles
export interface Role {
  id: string
  name: string
  color: string | null
  // 64-bit, as a decimal string (0.7.5)
  permissions: string
  position: number
  memberCount: number
  isEveryone: boolean
  // People can pick it for themselves (onboarding, 0.7.3)
  pickable?: boolean
  // Anyone who can post may @mention it (0.7.5)
  mentionable?: boolean
  // What a seeded role is (0.9.21), whatever it's called now; null for any other
  seeded?: 'provost' | 'proctor' | null
}

// GET /api/users/me/ownership: limit null means no limit
export interface Ownership {
  role: string
  limit: number | null
  owned: number
}

export interface TransferPerson {
  id: string
  name: string
  image: string | null
}

// An ownership transfer (4.4)
export interface Transfer {
  id: string
  // Its owner's title (0.9.20; null: "Principal")
  server: { id: string; name: string; ownerTitle?: string | null }
  from: TransferPerson
  to: TransferPerson
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired'
  // The role the outgoing Principal keeps (0.9.21): 'role' (its name now), 'none' (they chose none), or 'gone' (the role
  // they chose was deleted before it was accepted, so none; named as it was chosen)
  // `administrator`: the kept role holds Administrator (for the recipient's Review)
  keep: { kind: 'role' | 'none' | 'gone'; role: { id: string | null; name: string; color: string | null; administrator?: boolean } | null }
  expiresAt: string
  createdAt: string
}

export interface TransferCandidate extends TransferPerson {
  joinedAt: string
  instanceRole: string
  limit: number | null
  owned: number
  eligible: boolean
  reason: string
}

export interface ServerInvite {
  id: string
  code: string
  maxUses: number | null
  useCount: number
  expiresAt: string | null
  createdAt: string
  grantsHost: boolean
  // Ticked "for a group signing up together" (0.10.0 k4c5): sign-ups through it lift one address's hourly count
  forGroup?: boolean
  creator: { id: string; name: string }
  channel: { id: string; name: string } | null
  expired: boolean
  usedUp: boolean
}

export interface PublicUser {
  id: string
  name: string
  image: string | null
  // Message authors: the account is deactivated
  deactivated?: boolean
  // A bot (0.8.0)
  bot?: boolean
  // A demo account (0.9.19)
  demo?: boolean
}

// Your bots (0.8.0), as GET /api/bots/mine returns them
export interface BotToken {
  id: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
}
export interface Bot {
  id: string
  name: string
  image: string | null
  bio: string | null
  createdAt: string
  deactivatedAt: string | null
  tokens: BotToken[]
  // How many servers it's in
  servers: number
  addLink: string
  // Whether anyone with Manage server may add it (0.10.0); off, only you or an instance Admin
  public: boolean
}
// A bot's card (GET /api/bots/:id): for adding it to a server
export interface BotCard {
  id: string
  name: string
  image: string | null
  bio: string | null
  createdAt: string
  deactivated: boolean
  owner: { id: string; name: string; image: string | null }
  servers: number
  inServers: { id: string; name: string }[]
  mine: boolean
  public: boolean
  // Whether you may add it (0.10.0): it's public, it's yours, or you're an instance Admin with Manage users
  addable: boolean
}
// An incoming webhook (0.8.0), as a channel's settings list it; `url` only
// when it was just made or reset
export interface Webhook {
  id: string
  channelId: string
  userId: string
  name: string
  image: string | null
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  messageCount: number
  createdBy: string | null
  url?: string
}
// A bot in a server (GET /api/servers/:id/bots)
export interface ServerBot {
  id: string
  name: string
  image: string | null
  bio: string | null
  addedAt: string
  deactivated: boolean
  owner: { id: string; name: string }
  roleIds: string[]
}

export interface MentionRef {
  id: string
  name: string | null
  deleted: boolean
  // A role (0.7.5), drawn in its color; absent for a person
  kind?: 'role'
  color?: string | null
}

/**
 * A reaction as a message shows it. In an encrypted conversation (0.9.18) a sealed reaction is counted by the devices:
 * `sealedWho` is who has it on, and `serverCount` how many of the count are reactions from before,
 * which the server holds and names itself.
 */
export type ShownReaction = ReactionSummary & { sealedWho?: { id: string; name: string; image: string | null }[]; serverCount?: number }

export interface ChatMessage {
  id: string
  channelId: string
  authorId: string | null
  // null once the author deleted their account ("Deleted User")
  author: PublicUser | null
  // End-to-end encrypted (0.9.2): `content` is ciphertext made with this epoch's key; lib/e2ee opens it
  e2eeEpoch?: number | null
  // An imported message (0.9.2): the name its author had where it came from; no account is behind it
  importedAuthor?: string | null
  content: string
  // Posted by an instance Admin from the Moderator view: shown in red
  viaAdmin?: boolean
  // Held for a moderator before it was posted (0.9.12): when it was really sent
  heldSentAt?: string | null
  // A reply in this message's thread (3.2)
  parentId?: string | null
  // Its own thread: replies, the latest, and whether some are unseen by you
  replyCount?: number
  lastReplyAt?: string | null
  threadUnread?: boolean
  // Deleted but kept, as a placeholder, because its thread has replies
  deleted?: boolean
  // Pinned (3.1), and whether its thread is closed to replies
  pinnedAt?: string | null
  repliesLocked?: boolean
  // Its thread is locked (0.9.11, Manage threads); a forum's post carries its title, tags and state
  threadLocked?: boolean
  post?: ForumPostInfo
  // People it mentions (<@id> in content), named only if they're in the server
  mentions?: MentionRef[]
  // A voice invitation (3.13): shown as a card with Join
  voiceInvite?: VoiceInviteInfo | null
  // Reactions (3.17), oldest first, with whether you're among them
  reactions?: ShownReaction[]
  // Files (3.19), in the order they were attached
  attachments?: AttachmentInfo[]
  // A forwarded message (0.9.11): what it forwards. Its content is the line its sender wrote with it, and its files are the original's, copied
  forward?: ForwardInfo
  // A poll (0.7.5), as you see it
  poll?: Poll
  // A poll sealed for an encrypted conversation (0.9.18), while it's on its way; once sent, the e2ee store holds it
  sealedPoll?: SealedPollBody
  // Its sender took its link previews away (3.21)
  previewsHidden?: boolean
  // Its pictures blurred until someone chooses Show (0.9.18)
  sensitive?: boolean
  // A group DM event (2.8), shown as a line instead of a bubble
  event?: GroupEvent | null
  createdAt: string
  editedAt: string | null
  nonce?: string | null
  // Optimistic sends, before the server confirms
  pending?: boolean
  failed?: boolean
  // Written while this device had the conversation as encrypted (0.10.0): it goes out sealed, or not at all unless its
  // sender says so. `notSealed`: it couldn't be, because the conversation isn't encrypted now; its sender chooses
  underLock?: boolean
  notSealed?: boolean
  // Held by the send gate (0.10.0 E3-4 fix round 5, lib/e2ee/sendGate.ts): not sent, and why (Retry offered)
  heldWhy?: string
}

// message:pinned, and PUT .../pin (3.1). pinnedAt null: unpinned.
export interface PinUpdate {
  id: string
  channelId: string
  pinnedAt: string | null
  pinnedBy: { id: string; name: string } | null
  repliesLocked: boolean
}

// A channel's pinned messages (3.1)
export type PinnedMessage = ChatMessage & { pinnedAt: string; pinnedBy: { id: string; name: string } | null; replyCount: number }

// A search match (3.4, 2.3)
export type SearchResult = ChatMessage & { channelName: string }

export interface SearchPage {
  results: SearchResult[]
  total: number
  // More than `total` (0.10.0): the server counts so far and no further
  totalCapped?: boolean
  hasMore: boolean
  // The words searched for, to highlight
  terms: string[]
  // Pages that match (0.7.4), shown above messages; first page of results only
  pages?: PageHit[]
}

export interface PageHit {
  id: string
  channelId: string
  channelName: string
  title: string
  snippet: string
  updatedAt: string
  updatedBy: string | null
}

// kind 'server' joins a server; kind 'instance' only creates an account.
export type InvitePreview =
  | {
      kind: 'server'
      invite: { code: string; expiresAt: string | null; grantsHost: boolean; hostForYou?: boolean }
      // Signed out, an 18+ server's invite (0.10.0): its name only, with no member count and no inviter
      server: { name: string; iconUrl: string | null; iconColor?: string | null; iconLabel?: string | null; iconStyle?: 'made' | 'upload' | null; memberCount: number | null }
      inviter: { name: string } | null
      alreadyMember: boolean
      // You're banned from it (3.7), with the reason
      banned: { reason: string | null; expiresAt?: string | null } | null
      // Too new an account for a server that asks for older ones (0.9.12): when this one may join
      tooNewUntil?: string | null
      // Signed out, while the server asks for older accounts: signing up through this invite is paused
      newAccountsPaused?: boolean
      // Signed out, where Instance admin → Access says this invite makes no account (0.10.0): signing in still joins
      noNewAccounts?: boolean
      // Locked down during a raid (4.10): not taking new members
      lockedDown?: boolean
    }
  | {
      kind: 'instance'
      invite: { code: string; expiresAt: string | null; grantsHost: boolean; hostForYou?: boolean }
      instance: { name: string }
      inviter: { name: string }
      server: null
      alreadyMember: false
    }

export interface InstanceInvite {
  id: string
  code: string
  maxUses: number | null
  useCount: number
  expiresAt: string | null
  createdAt: string
  grantsHost: boolean
  // Ticked "for a group signing up together" (0.10.0 k4c5)
  forGroup?: boolean
  creator: { id: string; name: string }
  expired: boolean
  usedUp: boolean
}

/** A message that mentions you and you haven't read (0.9.13): GET /api/users/me/mentions. */
export interface UnreadMention {
  messageId: string
  serverId: string
  serverName: string
  channelId: string
  channelName: string
  // Who, as they go by in that server; null when the message is gone or you may not read its history
  author: { id: string; name: string; image: string | null } | null
  // The notification's words, plain; '' when you may not read that channel's history
  preview: string
  createdAt: string
}

/** A thread you follow, in any of your servers (0.9.13): GET /api/users/me/threads. */
export interface FollowedThread {
  serverId: string
  serverName: string
  parentId: string
  channelId: string
  channelName: string
  starter: { id: string; name: string | null } | null
  // The first message's words, plain; '' when it was deleted
  preview: string
  replyCount: number
  lastReplyAt: string
  lastReplier: string | null
  unread: boolean
  // Replies by others since you last read it
  newReplies: number
  why: 'chose' | 'started' | 'replied'
  // A page's discussion (0.7.4)
  pageId: string | null
}
