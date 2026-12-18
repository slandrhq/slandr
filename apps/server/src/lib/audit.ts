import { eq } from 'drizzle-orm'
import { auditLog, servers, user, type getDb } from '../db/index.js'
import { emitSafely } from './events.js'
import { chunksOf } from './chunks.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

// Badges (0.9.19, part nine): made, changed, given and taken, the instance's and every server's. Hosting (0.9.20): every
// Host made and how, requests answered, Host taken away, host invites Hosts make, and the ways changed
export type AuditCategory = 'roles' | 'moderation' | 'servers' | 'access' | 'badges' | 'hosting'

/**
 * Record an action for the audit log (6.6). `details` should carry the
 * names involved as they were at the time (people and servers can be
 * renamed or deleted later). Each entry is told to the event bus as
 * `audit` once written (0.9.1), so a module can stream, alert on or seal
 * entries without changing the log itself.
 */
export async function audit(db: Db | Tx, entry: {
  actorId: string | null
  serverId?: string | null
  category: AuditCategory
  action: string
  targetUserId?: string | null
  details?: Record<string, unknown>
}) {
  // Who did it, by name too: the log outlives their account.
  const [actor] = entry.actorId ? await db.select({ name: user.name }).from(user).where(eq(user.id, entry.actorId)).limit(1) : []
  const [written] = await db.insert(auditLog).values({
    actorId: entry.actorId,
    serverId: entry.serverId ?? null,
    category: entry.category,
    action: entry.action,
    targetUserId: entry.targetUserId ?? null,
    details: { ...(actor && { actorName: actor.name }), ...entry.details },
  }).returning()
  if (written) emitSafely('audit', written)
  return written
}

/**
 * Many entries by one actor at once (0.9.20: Earned turned on making a crowd of Hosts): one lookup of the actor's name
 * and one insert, each entry told to the event bus as `audit` does.
 */
export async function auditMany(db: Db | Tx, actorId: string | null, entries: { category: AuditCategory; action: string; targetUserId?: string | null; details?: Record<string, unknown> }[]) {
  if (!entries.length) return []
  const [actor] = actorId ? await db.select({ name: user.name }).from(user).where(eq(user.id, actorId)).limit(1) : []
  // A thousand entries a statement (a statement takes at most 65,535 bind parameters)
  const written: (typeof auditLog.$inferSelect)[] = []
  for (const some of chunksOf(entries)) {
    written.push(...await db.insert(auditLog).values(some.map((e) => ({
      actorId, serverId: null, category: e.category, action: e.action, targetUserId: e.targetUserId ?? null,
      details: { ...(actor && { actorName: actor.name }), ...e.details },
    }))).returning())
  }
  for (const w of written) emitSafely('audit', w)
  return written
}

/** An action inside a server; `details.server` keeps its name as it was. */
export async function auditServer(db: Db | Tx, entry: {
  actorId: string | null
  serverId: string
  category: AuditCategory
  action: string
  targetUserId?: string | null
  details?: Record<string, unknown>
}) {
  const [server] = await db.select({ name: servers.name }).from(servers).where(eq(servers.id, entry.serverId)).limit(1)
  await audit(db, { ...entry, details: { server: server?.name ?? null, ...entry.details } })
}
