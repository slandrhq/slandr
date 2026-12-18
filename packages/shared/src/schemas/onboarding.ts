import { z } from 'zod'
import { Permissions, toBits, type PermissionBits } from '../constants/permissions.js'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'

// Server onboarding (0.7.3): each server's welcome, rules, roles people pick
// for themselves and channels to start in, shown as steps on joining and
// kept in the server menu as "Welcome and rules".

/**
 * What a role people pick for themselves may never hold: anything that
 * moderates or manages, so nobody picks their way into power.
 */
export const UNPICKABLE_PERMISSIONS =
  Permissions.MANAGE_MESSAGES | Permissions.MUTE_MEMBERS | Permissions.DEAFEN_MEMBERS | Permissions.MOVE_MEMBERS |
  Permissions.MANAGE_CHANNELS | Permissions.MANAGE_ROLES | Permissions.MANAGE_SERVER | Permissions.KICK_MEMBERS |
  Permissions.BAN_MEMBERS | Permissions.ADMINISTRATOR | Permissions.MANAGE_INVITES | Permissions.PIN_MESSAGES |
  Permissions.EDIT_PAGES |
  // 0.9.11: the four of the new ones that are over other people
  Permissions.TIMEOUT_MEMBERS | Permissions.MANAGE_THREADS | Permissions.MANAGE_STAGE | Permissions.MANAGE_EVENTS |
  // 0.10.0 (F9): renaming everyone below the role, and removing the server's emoji, GIFs and sounds
  Permissions.MANAGE_NICKNAMES | Permissions.MANAGE_EMOJI

export const canBePicked = (permissions: PermissionBits) => (toBits(permissions) & UNPICKABLE_PERMISSIONS) === 0n

export const WELCOME_MAX_LENGTH = 2_000
export const RULES_MAX_LENGTH = 10_000
export const START_CHANNELS_MAX = 5

export const UpdateOnboardingSchema = z.object({
  enabled: z.boolean().optional(),
  welcome: z.string().max(WELCOME_MAX_LENGTH, tk('Keep the welcome under {{max, number}} characters', FILLED_IN_LATER)).optional(),
  rules: z.string().max(RULES_MAX_LENGTH, tk('Keep the rules under {{max, number}} characters', FILLED_IN_LATER)).optional(),
  // New members accept the rules before posting here
  rulesRequired: z.boolean().optional(),
  // The question above the roles people pick ("What do you work with?")
  question: z.string().trim().max(100).optional(),
  // Suggested in the last step, in order; the first opens when they're done
  startChannelIds: z.array(z.string().uuid()).max(START_CHANNELS_MAX, tk('Up to {{max}} channels', FILLED_IN_LATER)).optional(),
  // After changing the rules: a dot on Welcome and rules until read, or
  // (while rules are required) accepting them again before posting
  letEveryoneKnow: z.boolean().default(false),
  acceptAgain: z.boolean().default(false),
  changeNote: z.string().trim().max(200).optional(),
})
export type UpdateOnboardingInput = z.infer<typeof UpdateOnboardingSchema>

export const AcceptRulesSchema = z.object({ version: z.number().int().min(0) })
export const PickRolesSchema = z.object({ roleIds: z.array(z.string().uuid()).max(50) })

export interface Onboarding {
  enabled: boolean
  welcome: string
  rules: string
  rulesRequired: boolean
  rulesVersion: number
  rulesNewsAt: string | null
  rulesChangeNote: string | null
  question: string
  // The roles marked pickable, highest first
  roles: { id: string; name: string; color: string | null }[]
  // Channels to start in that you can see, in order
  channels: { id: string; name: string; topic: string | null }[]
  // Every chosen channel id (for editors)
  startChannelIds: string[]
}

/** Where you stand with this server's onboarding. */
export interface OnboardingMe {
  // When you finished (or closed) the steps; null: they show on opening the server
  onboardedAt: string | null
  rulesAcceptedVersion: number | null
  rulesSeenAt: string | null
  // The pickable roles you hold
  pickedRoleIds: string[]
  // You must accept the rules before posting here
  mustAccept: boolean
}
