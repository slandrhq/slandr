import { PermissionBitsSchema } from './role.js'
import { z } from 'zod'
import type { AttachmentInfo } from './message.js'
import { TalkLimitSchema } from './voice.js'
import { tk } from '../i18n/index.js'

// Pages (0.7.4): a channel of Markdown pages instead of messages.
// Forums and stages (0.9.11): a channel of posts, each with its own replies; a voice channel with an audience.
export const ChannelTypeSchema = z.enum(['text', 'voice', 'video', 'pages', 'category', 'forum', 'stage'])
export type ChannelType = z.infer<typeof ChannelTypeSchema>

/** How a forum's posts are ordered; Most reactions (0.9.18) counts the reactions on each post's first message, all time */
export const FORUM_SORTS = ['activity', 'newest', 'reactions'] as const
export type ForumSort = (typeof FORUM_SORTS)[number]
/** A forum's layout (0.9.18): a list of titles, or a gallery of each post's first picture */
export type ForumLayout = 'list' | 'gallery'
/** How a gallery shows its posts (0.9.18): masonry (each picture at its own shape, the default), a grid of squares, one large post at a time, or the list */
export const GALLERY_VIEWS = ['masonry', 'grid', 'large', 'list'] as const
export type GalleryView = (typeof GALLERY_VIEWS)[number]
export const GalleryViewSchema = z.object({ view: z.enum(GALLERY_VIEWS) })

export const ChannelSchema = z.object({
  id: z.string().uuid(),
  serverId: z.string().uuid(),
  name: z.string().min(1).max(100),
  type: ChannelTypeSchema,
  topic: z.string().max(1024).nullable(),
  position: z.number().int(),
  createdAt: z.coerce.date(),
})

export const ChannelNameSchema = z
  .string()
  .min(1, tk('Channel name is required'))
  .max(100)
  .regex(/^[a-z0-9-_]+$/, tk('Lowercase letters, numbers, hyphens and underscores only'))

// How many people a voice channel takes at once (4.5, 4.6); null is no limit.
export const MemberLimitSchema = z.number().int().min(1).max(99).nullable()

export const CreateChannelSchema = z.object({
  // A category's name is any text (0.7.5); a channel's is lowercase.
  name: z.string().trim().min(1, tk('A name is needed')).max(100),
  type: ChannelTypeSchema.default('text'),
  topic: z.string().max(1024).optional(),
  isPrivate: z.boolean().optional(),
  // Voice channels only
  memberLimit: MemberLimitSchema.optional(),
  // The category it goes in (0.7.5); none: above every category
  parentId: z.string().uuid().nullable().optional(),
  // Text channels only: slow mode (4.9), seconds between messages (0: off)
  slowModeSeconds: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(30), z.literal(60), z.literal(300), z.literal(900), z.literal(3600)]).optional(),
  // A forum only (0.9.18): its layout. Create a channel's Gallery card makes a forum with the Gallery layout.
  forumLayout: z.enum(['list', 'gallery']).optional(),
}).refine((c) => c.type === 'voice' || c.memberLimit == null, { message: tk('Only voice channels have a member limit'), path: ['memberLimit'] })
  .refine((c) => c.type === 'category' || ChannelNameSchema.safeParse(c.name).success, { message: tk('Lowercase letters, numbers, hyphens and underscores only'), path: ['name'] })
  .refine((c) => c.type !== 'category' || !c.parentId, { message: tk('A category can’t go in a category'), path: ['parentId'] })
  .refine((c) => c.type === 'forum' || c.forumLayout === undefined, { message: tk('Only a forum has a layout'), path: ['forumLayout'] })

export const UpdateChannelSchema = z.object({
  // Checked against the kind of channel by the server (a category's is any text).
  name: z.string().trim().min(1).max(100).optional(),
  topic: z.string().max(1024).optional().nullable(),
  position: z.number().int().optional(),
  // Only those let in can see it (4.1)
  isPrivate: z.boolean().optional(),
  // Voice channels only
  memberLimit: MemberLimitSchema.optional(),
  // People talking at once (0.9.18, part seven), voice channels only: off (null), or 2 to 10, under the instance's ceiling
  talkLimit: TalkLimitSchema.optional(),
  // Text channels only: slow mode (4.9), seconds between messages (0: off)
  slowModeSeconds: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(30), z.literal(60), z.literal(300), z.literal(900), z.literal(3600)]).optional(),
  // Move it into a category, or out of every one (0.7.5)…
  parentId: z.string().uuid().nullable().optional(),
  // …and whether it follows that category's permissions (the default) or keeps its own
  syncPermissions: z.boolean().optional(),
  // A forum (0.9.11): whether every post needs a tag, and how its list starts out
  forumRequireTag: z.boolean().optional(),
  forumSort: z.enum(FORUM_SORTS).optional(),
  // Its layout and where a gallery's view starts (0.9.18)
  forumLayout: z.enum(['list', 'gallery']).optional(),
  forumGalleryView: z.enum(GALLERY_VIEWS).optional(),
  // Age-restricted (0.9.12): closed to an account that hasn't said it is 18 or older
  ageRestricted: z.boolean().optional(),
})

// ---------------------------------------------------------------- forums (0.9.11)
export const FORUM_TAGS_MAX = 20
export const POST_TAGS_MAX = 5
export const FORUM_PINS_MAX = 2
export const POST_TITLE_MAX = 100
export const FORUM_TAG_COLORS = ['slate', 'iris', 'amber', 'ochre', 'red', 'pine', 'plum', 'ocean'] as const
export type ForumTagColor = (typeof FORUM_TAG_COLORS)[number]
export const PostTitleSchema = z.string().trim().min(1, tk('A post needs a title')).max(POST_TITLE_MAX)
const TagName = z.string().trim().min(1, tk('A tag needs a name')).max(24)

export const CreateForumTagSchema = z.object({
  name: TagName,
  color: z.enum(FORUM_TAG_COLORS).optional(),
  // Only people with Manage threads set it on a post ("Solved")
  moderated: z.boolean().optional(),
})
export const UpdateForumTagSchema = z.object({
  name: TagName.optional(),
  color: z.enum(FORUM_TAG_COLORS).nullable().optional(),
  moderated: z.boolean().optional(),
  position: z.number().int().min(0).max(100).optional(),
}).refine((b) => Object.keys(b).length > 0, tk('Nothing to change'))

/** A forum's tag, as its list and its settings show it. */
export interface ForumTag { id: string; name: string; color: ForumTagColor | null; moderated: boolean; position: number; posts?: number }

// What may change on a post: its author renames it, changes its tags (not the moderators' ones) and closes or reopens it;
// Manage threads does all of it on anyone's, and locks and pins.
export const UpdateForumPostSchema = z.object({
  // A gallery's post may have no title (0.9.18): '' takes it away, and its first line shows instead
  title: z.union([PostTitleSchema, z.literal('')]).optional(),
  tagIds: z.array(z.string().uuid()).max(POST_TAGS_MAX).optional(),
  closed: z.boolean().optional(),
  locked: z.boolean().optional(),
  pinned: z.boolean().optional(),
}).refine((b) => Object.keys(b).length > 0, tk('Nothing to change'))

/**
 * A forum's list: a page of posts, and the most one read gives, which a list read again after a change asks for at most
 * (0.10.2). 50, as since 0.9.6: the desktop app's copy of the client reads older instances too, which refuse more
 * (fix round 1, B1); a list showing more keeps those past the read (lib/postPages' reread)
 */
export const FORUM_POSTS_PAGE = 30
export const FORUM_POSTS_READ_MOST = 50

export const ForumPostsQuerySchema = z.object({
  // A gallery (0.9.18) shows every post, open or closed: 'all'
  state: z.enum(['open', 'closed', 'all']).default('open'),
  sort: z.enum(FORUM_SORTS).optional(),
  tag: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
  // The next page: how many to skip
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  // A page is 30; a list read again after a change asks for as many as it has shown and ten more, up to 50 (0.10.2)
  limit: z.coerce.number().int().min(1).max(FORUM_POSTS_READ_MOST).default(FORUM_POSTS_PAGE),
})

/** A post's own state, carried on its first message wherever that message is sent. A gallery's post may have no title (''). */
export interface ForumPostInfo { title: string; tagIds: string[]; locked: boolean; closedAt: string | null; pinnedAt: string | null }

/** A post in a forum's list. */
export interface ForumPostRow extends ForumPostInfo {
  id: string
  channelId: string
  /** The first message, as plain text, cut short */
  excerpt: string
  author: { id: string; name: string; image: string | null; bot?: boolean } | null
  createdAt: string
  replies: number
  lastReplyAt: string | null
  lastReplier: string | null
  /** Replies you haven't seen in a post you follow, or a post made since you last looked */
  unread: boolean
  files: number
  /** Its first message's first line, as plain text: what shows in place of a title a gallery's post doesn't have (0.9.18) */
  firstLine: string
  /** Its first picture, how many pictures its first message carries, and whether it's Sensitive (0.9.18) */
  cover: AttachmentInfo | null
  pictures: number
  /**
   * In a gallery, all of them in order, the cover first (0.10.2): what the viewer steps through before the post's
   * thread is read. The thread's say wins when it differs (a picture added, moved or removed since the list was read)
   */
  shown?: AttachmentInfo[]
  sensitive: boolean
  /** Reactions on its first message: how many in all, and the emoji most given (0.9.18) */
  reactions: number
  topReaction: string | null
}

// The server's channels, top to bottom (channel list reordering), and the
// category each is in when that changes (0.7.5).
export const ReorderChannelsSchema = z.object({
  channelIds: z.array(z.string().uuid()).min(1).max(500),
  parents: z.record(z.string().uuid(), z.string().uuid().nullable()).optional(),
  // Moved channels follow their new category's permissions (the default), or keep their own
  syncPermissions: z.boolean().optional(),
})

// Letting a role or a person into a private channel.
export const ChannelAccessSchema = z.object({
  kind: z.enum(['role', 'user']),
  subjectId: z.string().min(1).max(64),
})

export type Channel = z.infer<typeof ChannelSchema>
export type CreateChannelInput = z.infer<typeof CreateChannelSchema>
export type UpdateChannelInput = z.infer<typeof UpdateChannelSchema>

// One role's or person's permissions in a channel (0.7.5): allowed and
// denied, never both; neither is "inherit".
export const SetOverrideSchema = z.object({
  allow: PermissionBitsSchema,
  deny: PermissionBitsSchema,
}).refine((o) => (o.allow & o.deny) === 0n, tk('A permission can’t be both allowed and denied'))

export interface ChannelOverride {
  kind: 'role' | 'user'
  id: string
  name: string
  // A role's color and position; a person's avatar
  color?: string | null
  position?: number
  image?: string | null
  allow: string
  deny: string
  // You may change it (below you, with permissions you hold)
  editable: boolean
}
