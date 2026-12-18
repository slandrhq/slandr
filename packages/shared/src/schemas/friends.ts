import { z } from 'zod'
import { tk } from '../i18n/index.js'

// POST /api/friends/requests: ask someone to be friends (2.9).
export const FriendRequestSchema = z.object({ userId: z.string().min(1).max(64) })

// Who can send you friend requests (5.12). Your friend link works whatever this says.
export const FriendRequestSettings = ['everyone', 'servers', 'nobody'] as const
export type FriendRequestSetting = (typeof FriendRequestSettings)[number]
// Who can ring you (0.9.18, part two): a call in a DM or a group rings your devices for anyone who may message you
// in that conversation ('everyone', the default: people you share a server or a group with), only your friends
// ('friends'), or nobody ('nobody'). A call from someone who can't ring you still starts in a group and shows there
// with Join; in a DM their call buttons are off, saying why. A block either way stops it whatever this says.
export const RingSettings = ['everyone', 'friends', 'nobody'] as const
export type RingSetting = (typeof RingSettings)[number]
// PATCH /api/friends/settings: either or both
export const FriendSettingsSchema = z.object({ requestsFrom: z.enum(FriendRequestSettings).optional(), ringFrom: z.enum(RingSettings).optional() })
  .refine((v) => v.requestsFrom !== undefined || v.ringFrom !== undefined, tk('Nothing to change'))
