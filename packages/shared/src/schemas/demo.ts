import { z } from 'zod'
import { BioSchema, UserNameSchema } from './user.js'

/**
 * Demo accounts (0.9.19): accounts made to show the features (the showcase
 * server's cast), with no email and no password. An Admin with Manage users
 * makes one on Instance admin → Users (or the seed tool, through the same
 * route) and gets a token for it, shown once; the token is how it posts.
 */
export const CreateDemoAccountSchema = z.object({
  name: UserNameSchema,
  bio: BioSchema.optional(),
})

export const UpdateDemoAccountSchema = z.object({
  name: UserNameSchema.optional(),
  bio: BioSchema.nullable().optional(),
})

export type CreateDemoAccountInput = z.infer<typeof CreateDemoAccountSchema>
export type UpdateDemoAccountInput = z.infer<typeof UpdateDemoAccountSchema>

/**
 * The picture every demo account wears in place of an avatar (it can't set its own): a theatre mask, since a persona
 * is a mask. Sent as `image` wherever an avatar goes; the app draws it inline in the theme's colours, and outside the
 * app (a notification, an email) this file is served from the app's own address.
 */
export const DEMO_AVATAR = '/demo-avatar.svg'

/**
 * Demo servers (0.9.19): marked by an instance admin holding Public servers (Instance admin → Servers), with the channel
 * where a real person answers, which its demo accounts' cards point to (optional: a text channel or forum of that server).
 */
export const MarkDemoServerSchema = z.object({
  helpChannelId: z.string().uuid().nullable().optional(),
})
export type MarkDemoServerInput = z.infer<typeof MarkDemoServerSchema>
