import { z } from 'zod'

// Mentions are stored in message content as <@userId> (design decision:
// by id, rendered with the person's current name, "@Deleted User" if gone).
export const MENTION_PATTERN = /<@([A-Za-z0-9_-]{1,64})>/g

export const mentionToken = (userId: string) => `<@${userId}>`

// Mentioning many at once (0.7.5): everyone who can see the channel, only
// those online, or everyone holding a role (by id). Sent as these tokens only
// by those allowed to; anyone else's become plain text.
export const EVERYONE_TOKEN = '<!everyone>'
export const HERE_TOKEN = '<!here>'
export const ROLE_MENTION_PATTERN = /<@&([0-9a-f-]{36})>/g
export const roleMentionToken = (roleId: string) => `<@&${roleId}>`

/** The distinct role ids mentioned in some content. */
export function mentionedRoleIds(content: string): string[] {
  return [...new Set([...content.matchAll(ROLE_MENTION_PATTERN)].map((m) => m[1]))]
}
export const mentionsEveryone = (content: string) => content.includes(EVERYONE_TOKEN)
export const mentionsHere = (content: string) => content.includes(HERE_TOKEN)

/** The distinct user ids mentioned in some content. */
export function mentionedIds(content: string): string[] {
  return [...new Set([...content.matchAll(MENTION_PATTERN)].map((m) => m[1]))]
}

// Notifications (5.6)
export const NotificationLevels = ['all', 'mentions', 'nothing'] as const
export type NotificationLevel = (typeof NotificationLevels)[number]
// Until you choose otherwise, a server only tells you when you're mentioned.
export const DEFAULT_NOTIFICATION_LEVEL: NotificationLevel = 'mentions'
export const NotificationLevelSchema = z.object({
  level: z.enum(NotificationLevels).optional(),
  // Per server (0.7.5): @everyone and @here, and mentions of your roles, don't count for you
  ignoreEveryone: z.boolean().optional(),
  ignoreRoles: z.boolean().optional(),
  // Muted until then (0.7.5); null: not muted
  mutedUntil: z.string().datetime().nullable().optional(),
})

// "Until I turn it back on" (0.7.5): a mute that never runs out by itself.
export const MUTED_FOREVER = '9999-12-31T00:00:00.000Z'

// A channel's own notifications for you (0.7.5): its level (null: the
// server's) and muted until when (null: not muted).
export const ChannelNotificationSchema = z.object({
  level: z.enum(NotificationLevels).nullable().optional(),
  mutedUntil: z.string().datetime().nullable().optional(),
})

export interface ServerNotificationSettings { level: NotificationLevel; ignoreEveryone: boolean; ignoreRoles: boolean; mutedUntil: string | null }
export interface ChannelNotificationSettings { level: NotificationLevel | null; mutedUntil: string | null }
