import { z } from 'zod'
import { BioSchema, UserNameSchema } from './user.js'

/**
 * Bot accounts (0.8.0). A bot is a user made from Account settings → Bots,
 * owned by the account that made it. It never signs in: it connects with a
 * token (`Authorization: Bearer slandr_…`, or `auth: { token }` on the
 * socket), which stands for the bot entirely; its roles in each server are
 * its limits.
 */

// Every token starts with this, so a leaked one is easy to recognize
// (and a password or session can't be mistaken for one).
export const BOT_TOKEN_PREFIX = 'slandr_'

export const CreateBotSchema = z.object({
  name: UserNameSchema,
  bio: BioSchema.optional(),
})

export const UpdateBotSchema = z.object({
  name: UserNameSchema.optional(),
  bio: BioSchema.nullable().optional(),
  // Public (0.10.0): anyone with Manage server may add it; off, only its owner or an instance Admin
  public: z.boolean().optional(),
})

// A bot's own count for today (0.10.0, POST /api/bots/me/usage): one more, unless today's count has reached `cap`
export const BotUsageSchema = z.object({ cap: z.number().int().min(1).max(1_000_000) })

// What a member of a server may do there, asked by a bot in it (0.10.0, S25, POST /api/bots/me/standing): the bot acting
// for someone checks each step against what they could do by hand. Up to 200 channels at a time, ones the bot sees
export const BOT_STANDING_CHANNELS_MAX = 200
export const BotStandingSchema = z.object({
  serverId: z.string().uuid(),
  userId: z.string().min(1).max(64),
  channelIds: z.array(z.string().uuid()).max(BOT_STANDING_CHANNELS_MAX).default([]),
})

// Adding a bot to a server (Server settings → Bots): which one, and the
// roles it starts with (only roles below your own, like giving a role).
export const AddBotSchema = z.object({
  botId: z.string().min(1).max(64),
  roleIds: z.array(z.string().uuid()).max(50).default([]),
})

// How many bots each account may make (Instance admin → Access); 0 turns
// making bots off for everyone but leaves the existing ones.
export const BotsPerAccountSchema = z.number().int().min(0).max(50)

export type CreateBotInput = z.infer<typeof CreateBotSchema>
export type UpdateBotInput = z.infer<typeof UpdateBotSchema>
export type AddBotInput = z.infer<typeof AddBotSchema>
