import { z } from 'zod'
import { tk } from '../i18n/index.js'

// Codes are 10 lowercase base32 characters shown as two groups of five,
// e.g. "4f8kq-z2nrx" (~50 bits, too many to guess through the public preview).
const RANDOM_CODE = /^[a-z2-7]{5}-[a-z2-7]{5}$/

/**
 * A server's own link (0.9.2): a word it chose in place of a random code,
 * `/i/workshop`. 3 to 32 lowercase letters, digits or hyphens, starting and
 * ending with a letter or digit. It's an invite's code like any other, so
 * every place a code works, the word does.
 */
export const VANITY_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/
export const VanitySlugSchema = z.string().trim().toLowerCase().regex(VANITY_SLUG, tk('3 to 32 letters, numbers or hyphens'))
export const SetVanitySchema = z.object({ slug: VanitySlugSchema })
/** Hours between two changes of a server's link, so words can't be grabbed and swapped. */
export const VANITY_CHANGE_HOURS = 24
/** Words no server may take: the app's own addresses and names people would mistake for the instance. */
export const VANITY_RESERVED = [
  'admin', 'administrator', 'api', 'app', 'about', 'account', 'accounts', 'auth', 'bot', 'bots', 'channels', 'creator', 'docs', 'guide', 'help', 'home',
  'host', 'instance', 'invite', 'invites', 'join', 'login', 'logout', 'media', 'moderator', 'new', 'official', 'owner', 'root', 'security', 'server',
  'servers', 'settings', 'setup', 'sign-in', 'sign-up', 'signin', 'signup', 'slandr', 'candr', 'staff', 'status', 'support', 'system', 'www',
] as const

export const InviteCodeSchema = z.string().refine((c) => RANDOM_CODE.test(c) || VANITY_SLUG.test(c))

export interface VanityView {
  /** The word, or null when the server has no link of its own */
  slug: string | null
  uses: number
  /** When it may next be changed (null: now) */
  changeableAt: string | null
  /** Whether this server may have one (the instance, or what it's backed with, says) */
  allowed: boolean
}

export const InviteExpiryHours = [1, 6, 24, 168] as const

export const CreateInviteSchema = z.object({
  // null or omitted = unlimited / never expires
  maxUses: z.number().int().min(1).max(1000).nullable().optional(),
  expiresInHours: z.union([z.literal(1), z.literal(6), z.literal(24), z.literal(168)]).nullable().optional(),
  // Channel the new member lands in; defaults to the server's first channel.
  channelId: z.string().uuid().nullable().optional(),
  // Make host invites, or a Host while Hosts invite Hosts is on (0.9.20, one person, counted in their month): whoever
  // opens it becomes a Host, a new account or (since 0.9.20) a User who already has one.
  grantsHost: z.boolean().optional(),
  // A group invite (0.10.0 k4c, S122): for a group signing up together, so sign-ups through it from one address aren't
  // held to that address's 10 an hour (failures still count, against 500). Needs maxUses. On a server's invite only
  // while the instance allows it (Access), and only for someone holding Manage server there; never a bot.
  forGroup: z.boolean().optional(),
})

export type CreateInviteInput = z.infer<typeof CreateInviteSchema>
