/**
 * The API as a program sees it (docs/api/index.md): the shapes of what the
 * documented routes return and the events carry. These mirror the
 * documentation; fields may be added, and the documentation says when one
 * changes.
 */

import type { BannerDesign } from './banner.js'

/**
 * An account as others see it: never an email.
 * @since 0.8.0
 */
export interface Author {
  id: string
  name: string
  image: string | null
  /** A bot account, or an incoming webhook's author */
  bot?: boolean
  /** The account is deactivated */
  deactivated?: boolean
}

/**
 * Someone mentioned in a message's content (`<@id>`, or `<@&id>` for a role).
 * @since 0.8.0
 */
export interface Mention {
  id: string
  name: string | null
  deleted?: boolean
  kind?: 'role'
}

/** @since 0.8.0 */
export interface Attachment {
  id: string
  filename: string
  size: number
  contentType: string
  url: string
  width?: number | null
  height?: number | null
}

/**
 * A message, as GET …/messages returns it and `message:new` carries it.
 * @since 0.8.0
 */
export interface Message {
  id: string
  channelId: string
  /** null once the author's account is deleted */
  authorId: string | null
  author: Author | null
  /** Chat Markdown; mentions as `<@id>`, roles as `<@&id>`, `<!everyone>` and `<!here>` */
  content: string
  /** A reply in another message's thread */
  parentId: string | null
  createdAt: string
  editedAt?: string | null
  deletedAt?: string | null
  /** A system line (someone joined a group…), not something said */
  event?: string | null
  mentions?: Mention[]
  attachments?: Attachment[]
  /** A forwarded message (0.9.11): `content` is the line its sender wrote with it, `attachments` are copies of the original's files, and this is what it forwards */
  forward?: Forward
  /** Held for a moderator before it was posted (0.9.12): when it was really sent */
  heldSentAt?: string | null
  /** A forum's post (0.9.11): on the message that starts it */
  post?: { title: string; tagIds: string[]; locked: boolean; closedAt: string | null; pinnedAt: string | null }
}

/**
 * What a forwarded message carries. `source` is ids only: the channel is named, and can be opened, by those who can see it.
 * @since 0.9.11
 */
export interface Forward {
  /** Who wrote the original; null once their account is gone (`authorName` is their name when it was forwarded) */
  author: { id: string; name: string; image: string | null; bot?: boolean } | null
  authorName: string
  /** Its text, with mentions written out as plain names: a forward mentions nobody */
  content: string
  sentAt: string
  /** Where it came from; `messageId` is null once the original is deleted, and `source` once its channel is */
  source: { serverId: string | null; channelId: string; messageId: string | null } | null
}

/** @since 0.8.0 */
export interface Server {
  id: string
  name: string
  description: string | null
  ownerId: string
}

/**
 * 'forum' and 'stage' since 0.9.11
 * @since 0.8.0
 */
export type ChannelType = 'text' | 'voice' | 'video' | 'pages' | 'category' | 'forum' | 'stage'

/** @since 0.8.0 */
export interface Channel {
  id: string
  serverId: string
  name: string
  type: ChannelType
  topic?: string | null
  /** The category it sits in */
  parentId?: string | null
  /** What you may do in it (0.9.11): your roles' permissions with the channel's own on top, as a decimal string */
  permissions?: string
  /** Age-restricted (0.9.12): closed to an account that hasn't said it is 18 or older */
  ageRestricted?: boolean
  /** In the channel list only: closed to you, because you are still to be asked ('ask') or answered no ('no'). Then `permissions` is "0" */
  gated?: 'ask' | 'no'
}

/**
 * A member of a server, as GET /api/servers/:id/members lists them.
 * @since 0.8.0
 */
export interface Member extends Author {
  joinedAt: string
  online: boolean
  isOwner: boolean
  /** Their highest role above @everyone */
  role: { id: string; name: string; position: number } | null
  roleIds?: string[]
  /**
   * Their banner made in the app, the server's own for them or their account's (null where an uploaded picture is shown,
   * or there's none)
   * @since 0.9.21
   */
  bannerDesign?: BannerDesign | null
}

/**
 * A direct conversation, as GET /api/dms lists them (groups have `group` instead of `person`).
 * @since 0.8.0
 */
export interface Conversation {
  channelId: string
  person: Author | null
  group: { name: string; count: number } | null
  lastAuthorId: string | null
  lastContent: string | null
  lastAt: string | null
}

/**
 * An unread message that mentions you, as GET /api/users/me/mentions lists them (0.9.13).
 * @since 0.9.13
 */
export interface UnreadMention {
  messageId: string
  serverId: string
  serverName: string
  channelId: string
  channelName: string
  /** By the name and picture they go by in that server; null for an account that is gone */
  author: { id: string; name: string; image: string | null } | null
  /** Plain text, up to 140 characters, mentions as `@Name`; empty in a channel whose history you may not read */
  preview: string
  createdAt: string
}

/**
 * A thread you follow, as GET /api/users/me/threads lists them (0.9.13). GET /api/servers/:id/threads lists a server's own without `serverId`, `serverName` and `newReplies`.
 * @since 0.9.13
 */
export interface FollowedThread {
  serverId: string
  serverName: string
  /** The message the thread hangs from */
  parentId: string
  channelId: string
  channelName: string
  starter: { id: string; name: string | null } | null
  /** The first message's text, plain, up to 200 characters; empty once it is deleted */
  preview: string
  replyCount: number
  lastReplyAt: string
  lastReplier: string | null
  /** It has replies from others that you haven't seen… */
  unread: boolean
  /** …and how many */
  newReplies: number
  /** You followed it by hand, started it, or replied in it */
  why: 'chose' | 'started' | 'replied'
  /** A page's discussion: the page it belongs to */
  pageId: string | null
}

/**
 * What a program sends with `message:send`.
 * @since 0.8.0
 */
export interface MessageSend {
  /** A UUID of the sender's choosing: sending the same one twice posts once */
  nonce: string
  channelId: string
  content: string
  /** Reply in this message's thread */
  parentId?: string
  /** Files uploaded first with POST /api/attachments */
  attachmentIds?: string[]
  /** In a forum (0.9.11), with no parentId: the post's title (needed), and up to five of the forum's tags */
  title?: string
  tagIds?: string[]
}

/**
 * The answer to `message:send` (and the other acknowledged events).
 * @since 0.8.0
 */
export type Ack<T = object> = ({ success: true } & T) | { success: false; error: string; code?: string }

/**
 * The socket events documented as public: what a program sends (→) and hears (←).
 * @since 0.8.0
 */
export const PublicEvents = {
  /**
   * → { channelId }: hear a channel
   * @since 0.8.0
   */
  CHANNEL_JOIN: 'channel:join',
  /**
   * → { channelId }
   * @since 0.8.0
   */
  CHANNEL_LEAVE: 'channel:leave',
  /**
   * → MessageSend; ack { messageId }
   * @since 0.8.0
   */
  MESSAGE_SEND: 'message:send',
  /**
   * ← Message
   * @since 0.8.0
   */
  MESSAGE_NEW: 'message:new',
  /**
   * ← { id, channelId, content, editedAt }
   * @since 0.8.0
   */
  MESSAGE_EDITED: 'message:edited',
  /**
   * ← { id, channelId }
   * @since 0.8.0
   */
  MESSAGE_DELETED: 'message:deleted',
  /**
   * → { channelId }
   * @since 0.8.0
   */
  TYPING_START: 'typing:start',
  /**
   * → { channelId }
   * @since 0.8.0
   */
  TYPING_STOP: 'typing:stop',
  /**
   * ← { channelId, userId, typing }
   * @since 0.8.0
   */
  TYPING_UPDATE: 'typing:update',
  /**
   * ← { serverId, member: Member }
   * @since 0.8.0
   */
  MEMBER_JOINED: 'member:joined',
  /**
   * ← { serverId, userId }
   * @since 0.8.0
   */
  MEMBER_LEFT: 'member:left',
  /**
   * ← { serverId, channel: Channel }
   * @since 0.8.0
   */
  CHANNEL_CREATED: 'channel:created',
  /**
   * ← { serverId, channel: Channel }
   * @since 0.8.0
   */
  CHANNEL_UPDATED: 'channel:updated',
  /**
   * ← { serverId, channelId }
   * @since 0.8.0
   */
  CHANNEL_DELETED: 'channel:deleted',
  /**
   * ← { serverId, channelId, messageId, authorId }: something happened in a channel you haven't joined
   * @since 0.8.0
   */
  CHANNEL_ACTIVITY: 'channel:activity',
  /**
   * ←: your conversations changed
   * @since 0.8.0
   */
  DMS_CHANGED: 'dms:changed',
  /**
   * ← { serverId }: which channels you can see in a server changed (a private channel opened or closed to you, channels moved); ask for its channels again
   * @since 0.9.8
   */
  CHANNELS_CHANGED: 'channels:changed',
  /**
   * ← { serverId }: a server you were in is gone
   * @since 0.9.8
   */
  SERVER_DELETED: 'server:deleted',
} as const
/** @since 0.8.0 */
export type PublicEvent = (typeof PublicEvents)[keyof typeof PublicEvents]
