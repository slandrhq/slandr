import { and, eq } from 'drizzle-orm'
import { servers, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/**
 * Which of this instance's public pages led to a sign-up (0.9.19, account.created's `from`): the front page, or a
 * public server's page, whose Create an account or Join was pressed through /api/public/press/*. The press sends the
 * browser on with the page in the address (`/register?from=front`, `/register?from=<serverId>`, `/i/<code>?from=<serverId>`);
 * the page keeps it in memory and in its address while the person signs up (never a cookie or the browser's storage) and
 * sends it with the sign-up. The server reads it back here: 'front', or the id of a server that exists and is public,
 * else nothing. It's a count, so a value typed by hand only moves a number; it carries a page, never a person.
 */

export type SignUpFrom = 'front' | { serverId: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The page a sign-up's `from` names by its shape alone, or null: anything else names nothing, and nothing here throws. */
export function readFrom(value: unknown): SignUpFrom | null {
  if (value === 'front') return 'front'
  if (typeof value !== 'string' || value.length !== 36) return null
  const id = value.toLowerCase()
  return UUID.test(id) ? { serverId: id } : null
}

/** The page a sign-up's `from` names, checked: the front page, or a server that exists and is public now. */
export async function signUpFrom(db: Db, value: unknown): Promise<SignUpFrom | null> {
  const from = readFrom(value)
  if (!from || from === 'front') return from
  const [row] = await db.select({ id: servers.id }).from(servers).where(and(eq(servers.id, from.serverId), eq(servers.public, true))).limit(1)
  return row ? from : null
}

/** Where a press sends the browser, with the page it was pressed on in the address. */
export function withFrom(path: string, from: SignUpFrom): string {
  return `${path}${path.includes('?') ? '&' : '?'}from=${from === 'front' ? 'front' : from.serverId}`
}
