import { InstancePermissions, Permissions } from '@slandr/shared'

/**
 * A name for a guard a factory makes (0.10.0, K2): `requirePermission(MANAGE_ROLES)`, `rateLimit(createServer)`. A
 * function returned from another has no name of its own, so the route inventory (GET /api/test/routes,
 * test/routes.json) couldn't tell one from another. Set once, when the route is registered: nothing per request.
 * The names are identifiers, not words anyone reads.
 */
export function guardName<T extends (...args: never[]) => unknown>(fn: T, name: string): T {
  Object.defineProperty(fn, 'name', { value: name })
  return fn
}

/**
 * The sign-in guards themselves (middleware/requireAuth.ts adds them), so the inventory knows one by what it is and not
 * only by its name: a function merely named `requireAuth` is recorded as `requireAuth(not the middleware's)`.
 */
const signInGuards = new WeakSet<object>()
export const isSignInGuard = (fn: object) => signInGuards.has(fn)
export function signInGuard<T extends object>(fn: T): T {
  signInGuards.add(fn)
  return fn
}
const SIGN_IN_NAMES = new Set(['requireAuth', 'requireSignedIn', 'requireInstanceAdmin', 'requireCreator'])

/** A route guard's name for the inventory: its own, or that name marked when it claims a sign-in guard's and isn't one. */
export function inventoryName(fn: { name: string }): string {
  const claims = SIGN_IN_NAMES.has(fn.name) || fn.name.startsWith('requireInstancePermission(')
  return claims && !isSignInGuard(fn) ? `${fn.name}(not the middleware's)` : fn.name
}

/** A server permission's bits by their names, `KICK_MEMBERS|BAN_MEMBERS` for several (a bit with no name in hex). */
export function permissionNames(bits: bigint): string {
  const names = Object.entries(Permissions).filter(([, b]) => (bits & b) !== 0n).map(([n]) => n)
  const rest = bits & ~Object.values(Permissions).reduce((a, b) => a | b, 0n)
  return [...names, ...(rest ? [`0x${rest.toString(16)}`] : [])].join('|') || '0'
}

/** The same for instance permissions. */
export function instancePermissionNames(bits: number): string {
  const names = Object.entries(InstancePermissions).filter(([, b]) => (bits & b) !== 0).map(([n]) => n)
  const rest = bits & ~Object.values(InstancePermissions).reduce((a, b) => a | b, 0)
  return [...names, ...(rest ? [`0x${(rest >>> 0).toString(16)}`] : [])].join('|') || '0'
}
