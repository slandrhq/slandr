import { z } from 'zod'
import { ALL_PERMISSIONS } from '../constants/permissions.js'
import { hasInvisible, readsAs } from '../lookalike.js'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'

export const EVERYONE_ROLE = '@everyone'
/** Roles in one server, @everyone included: what an import takes (ARCHIVE_LIMITS) and what Discord has */
export const MAX_ROLES_PER_SERVER = 250

export const RoleNameSchema = z
  .string()
  .trim()
  .min(1, tk('Role name is required'))
  .max(32)
  .refine((name) => name.toLowerCase() !== EVERYONE_ROLE, tk('That name is reserved'))

// #rrggbb, or null for no color. Names show in the color of someone's
// highest colored role.
export const RoleColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, tk('Use a #rrggbb color')).nullable()

// Only defined bits: a decimal string (64-bit, 0.7.5) or a number, as a bigint.
export const PermissionBitsSchema = z
  .union([z.string().regex(/^\d{1,20}$/, tk('Permissions are a number')), z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)])
  .transform((v) => BigInt(v))
  .refine((bits) => (bits & ~ALL_PERMISSIONS) === 0n, tk('Unknown permission'))

export const CreateRoleSchema = z.object({
  name: RoleNameSchema,
  color: RoleColorSchema.optional(),
  permissions: PermissionBitsSchema.optional(),
})

// @everyone takes permissions only: it can't be renamed or colored.
export const UpdateRoleSchema = z
  .object({
    name: RoleNameSchema.optional(),
    color: RoleColorSchema.optional(),
    permissions: PermissionBitsSchema.optional(),
    // People can pick this role (onboarding, 0.7.3); never with powerful permissions
    pickable: z.boolean().optional(),
    // Anyone who can post may @mention it (0.7.5)
    mentionable: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, tk('Nothing to change'))

export const MoveRoleSchema = z.object({ direction: z.enum(['up', 'down']) })

/**
 * The owner's title (0.9.20): what a server calls its Principal, set by the Principal alone on their entry in Server settings
 * → Roles. Null (or empty) is the default, "Principal", which each person reads in their own language; a chosen title
 * ("President", "Captain") shows as typed, like a role's name. A role's rules: one line, up to a role name's length,
 * not @everyone, and (the server's checks) the word filter and no instance rank's name (ownerTitleImitates). The
 * messages are phrases for the catalog: the server answers them in the asker's language.
 */
export const OWNER_TITLE_MAX = 32
export const OwnerTitleSchema = z.object({
  title: z.string().trim()
    .max(OWNER_TITLE_MAX, tk('A title can be up to {{max}} characters', FILLED_IN_LATER))
    // eslint-disable-next-line no-control-regex
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), tk('A title is one line of text'))
    // (format and default-ignorable characters: zero-width, bidi controls, the soft hyphen, variation selectors, the
    // Hangul fillers; a title that hides some could read as anything, and one made of them only would show blank)
    .refine((s) => !hasInvisible(s), tk('A title can’t hold invisible characters'))
    .refine((s) => s.toLowerCase() !== EVERYONE_ROLE, tk('That name is reserved'))
    .nullable()
    .transform((t) => t || null),
})
export type OwnerTitleInput = z.infer<typeof OwnerTitleSchema>

/** The instance's built-in ranks, highest first: a server's owner can't be titled as one (the server adds each language's word for them) */
export const INSTANCE_RANK_WORDS = ['Creator', 'Admin', 'Host', 'User'] as const
/** The two that run the instance: a title can't hold either even as one of its words ("Server Admin", "Co-Creator") */
export const INSTANCE_STAFF_WORDS = ['Creator', 'Admin'] as const

/**
 * The rank a title passes for, or null (lookalike.ts reads it as it looks: nothing invisible, no accents or marks,
 * Cyrillic and Greek lookalikes as Latin, digits standing for letters, plurals). Refused when it reads as one of
 * `ranks` whole (the built-in four in every language the instance offers, and the instance's own roles' names), or
 * when one of its words does as one of `staff` (Creator and Admin, in each language), a word split at its capitals and
 * between letters and digits too: "Server Admin", "SuperAdmin", "Admin2". A real longer word passes: "Administrator".
 */
export function ownerTitleImitates(title: string, ranks: readonly string[], staff: readonly string[] = []): string | null {
  return readsAs(title, ranks, staff)
}
