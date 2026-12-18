import { and, eq, sql, type SQLWrapper } from 'drizzle-orm'
import { ALL_INSTANCE_PERMISSIONS, INSTANCE_ADMIN_PERMISSIONS, type InstanceAccess, type Translate, tk } from '@slandr/shared'
import { account, instanceRoles, passkey, signInProviders, user, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export type BuiltinRole = 'admin' | 'host' | 'user'

/** A seeded role's id ('user' is what new accounts get). */
export async function builtinRoleId(db: Db | Tx, builtin: BuiltinRole) {
  const [role] = await db.select({ id: instanceRoles.id }).from(instanceRoles).where(eq(instanceRoles.builtin, builtin)).limit(1)
  return role?.id ?? null
}

/**
 * What these columns of an account add up to (see InstanceAccess in shared). An account that runs the instance (its
 * role opens Instance admin, or it is the Creator) but has no password (0.9.13) keeps its rank and everything else,
 * and none of what runs the instance: `passwordFirst`, until it sets one. (`hasPassword` left out: as it was.)
 */
export function accessFrom(row: {
  role: string
  roleId: string | null
  roleName: string | null
  rolePosition: number | null
  permissions: number | null
  hasPassword?: boolean
}, fallback?: { id: string; name: string; position: number; permissions: number } | null): InstanceAccess {
  const locked = row.hasPassword === false
  if (row.role === 'creator') {
    return locked
      ? { isCreator: true, permissions: ALL_INSTANCE_PERMISSIONS & ~INSTANCE_ADMIN_PERMISSIONS, role: null, rank: null, passwordFirst: true }
      : { isCreator: true, permissions: ALL_INSTANCE_PERMISSIONS, role: null, rank: null }
  }
  // No role (or it was deleted): the User role.
  const role = row.roleId
    ? { id: row.roleId, name: row.roleName!, position: row.rolePosition!, permissions: row.permissions ?? 0 }
    : fallback ?? null
  const permissions = role?.permissions ?? 0
  const passwordFirst = locked && (permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0
  return {
    isCreator: false,
    permissions: passwordFirst ? permissions & ~INSTANCE_ADMIN_PERMISSIONS : permissions,
    role: role ? { id: role.id, name: role.name, position: role.position } : null,
    rank: role?.position ?? 0,
    ...(passwordFirst && { passwordFirst: true }),
  }
}

/**
 * Whether the account `userId` (a column or a value) has a password: a credential account with a non-empty one. The one
 * rule (0.9.13) for access, the Users page and Confirm it's you; an account that runs the instance must have one.
 */
export const passwordHeld = (userId: SQLWrapper | string) =>
  sql<boolean>`exists (select 1 from ${account} where ${account.userId} = ${userId} and ${account.providerId} = 'credential' and ${account.password} is not null and ${account.password} <> '')`
export async function hasPassword(db: Db | Tx, userId: string) {
  const [row] = await db.select({ held: passwordHeld(userId) }).from(user).where(eq(user.id, userId)).limit(1)
  return !!row?.held
}

/**
 * An account with nothing left to sign in with (0.9.18, part five): no password, no passkey, and no connection to a
 * sign-in provider that is on (its connection was dropped when the provider moved to another issuer, or the provider was
 * turned off or removed). Signing in again through a provider, which Confirm it's you asks of an account with no
 * password, can't happen; a reset link is its way to a password.
 */
export async function strandedAccount(db: Db | Tx, userId: string) {
  if (await hasPassword(db, userId)) return false
  const [key] = await db.select({ id: passkey.id }).from(passkey).where(eq(passkey.userId, userId)).limit(1)
  if (key) return false
  const [way] = await db.select({ id: account.id }).from(account).innerJoin(signInProviders, eq(signInProviders.id, account.providerId))
    .where(and(eq(account.userId, userId), eq(signInProviders.enabled, true))).limit(1)
  return !way
}

/**
 * "<name> needs a password before they can hold <role>" (0.9.13): what giving such a role (a role's name), or the Creator
 * (`role` null), answers, in the asker's language (0.9.20: two whole sentences).
 */
export const passwordNeeded = (t: Translate, name: string, role: string | null) => (role === null
  ? t('{{name}} needs a password before they can be the Creator: they can set one under Security.', { name })
  : t('{{name}} needs a password before they can hold {{role}}: they can set one under Security.', { name, role }))
export const PASSWORD_FIRST = tk('Set a password to use the Control panel. You can set one under Your account → Security.')

/** The instance role and permissions of one account, or null if there's no such account. */
export async function getInstanceAccess(db: Db | Tx, userId: string): Promise<InstanceAccess | null> {
  const [row] = await db
    .select({
      role: user.role,
      roleId: instanceRoles.id,
      roleName: instanceRoles.name,
      rolePosition: instanceRoles.position,
      permissions: instanceRoles.permissions,
      hasPassword: passwordHeld(user.id),
    })
    .from(user)
    .leftJoin(instanceRoles, eq(user.instanceRoleId, instanceRoles.id))
    .where(eq(user.id, userId))
    .limit(1)
  if (!row) return null
  return accessFrom(row, row.roleId ? null : await userRole(db))
}

async function userRole(db: Db | Tx) {
  const [role] = await db
    .select({ id: instanceRoles.id, name: instanceRoles.name, position: instanceRoles.position, permissions: instanceRoles.permissions })
    .from(instanceRoles)
    .where(eq(instanceRoles.builtin, 'user'))
    .limit(1)
  return role ?? null
}

export { canChangeInstanceBits, canEditRole, canGrantRole, canManageAccount } from '@slandr/shared'
