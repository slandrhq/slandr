import type { FastifyInstance } from 'fastify'
import { sql } from 'drizzle-orm'
import { getInstanceSettings, instanceName } from './instance.js'
import { textArray } from './storageRefs.js'
import { audit } from './audit.js'
import { notify, noticeSubject } from './reports.js'

// ------------------------------------------------------------------
// A connected account belongs to the issuer it was connected through
// (0.9.18, part five). Better Auth matches a sign-in by the provider's id
// and the person's id at the provider, so an OpenID Connect provider
// re-pointed at another issuer under the same id (or removed and added
// again with the same name) could sign in as anyone who connected the old
// one, with no two-step code asked. Each connection keeps the issuer it was
// made with (account.issuer, written when it is made: lib/auth.ts), and one
// whose provider's issuer is no longer that one is dropped: when the
// provider is saved, and again whenever the server starts (the providers are
// read then, so nothing signs in with an old connection in between).
// Dropped, not set aside: connecting it again from Security is one step,
// and a connection kept for an issuer that may come back is one more way in
// to watch.
// ------------------------------------------------------------------

export interface DroppedConnection { userId: string; providerId: string; name: string }

/**
 * Drop every OpenID Connect connection whose issuer isn't its provider's now (one provider's, or every provider's),
 * audit it once a provider, and tell each person. `actorId`: whoever saved the provider (null: the server, at its
 * start). Returns what went.
 */
export async function dropForeignConnections(fastify: FastifyInstance, { providerId, actorId }: { providerId?: string; actorId: string | null }): Promise<DroppedConnection[]> {
  const dropped = await fastify.db.execute<{ user_id: string; provider_id: string; name: string; issuer: string | null }>(sql`
    delete from account a using sign_in_providers p
    where p.id = a.provider_id and p.kind = 'oidc' and a.issuer is distinct from p.issuer
      ${providerId ? sql`and p.id = ${providerId}` : sql``}
    returning a.user_id, a.provider_id, p.name, p.issuer`)
  const rows = dropped.rows.map((r) => ({ userId: r.user_id, providerId: r.provider_id, name: r.name, issuer: r.issuer }))
  for (const id of new Set(rows.map((r) => r.providerId))) {
    const these = rows.filter((r) => r.providerId === id)
    await audit(fastify.db, {
      actorId, category: 'access', action: 'sign-in.connections-dropped',
      details: { name: these[0].name, issuer: these[0].issuer, people: new Set(these.map((r) => r.userId)).size, ...(actorId === null && { auto: true }) },
    })
  }
  // Who has no way in left (the Sign-in page's "signs in only this way": no other account row at all) is told how to get
  // one: a reset link, by email from Forgot password or from an Admin. Everyone else connects it again.
  const people = [...new Set(rows.map((r) => r.userId))]
  const left = people.length
    ? new Set((await fastify.db.execute<{ user_id: string }>(sql`select distinct user_id from account where user_id = any(${textArray(people)})`)).rows.map((r) => r.user_id))
    : new Set<string>()
  const emailOn = (await getInstanceSettings(fastify.db)).emailEnabled
  for (const r of rows) {
    // In their language (0.9.20): what happened, and what to do now, two sentences side by side
    await notify(fastify, r.userId, (t) => {
      const moved = t('{{instance}}’s {{provider}} sign-in now goes to another address, so your {{provider}} connection was removed.', { instance: instanceName(), provider: r.name })
      const next = left.has(r.userId)
        ? t('Connect it again under Your account → Security if you still want to sign in with it.')
        : emailOn
          ? t('It was your only way to sign in: use Forgot password on the sign-in page to get a link by email, choose a password with it, then connect it again under Security if you want to.')
          : t('It was your only way to sign in: ask an Admin for a reset link (Forgot password on the sign-in page asks them), choose a password with it, then connect it again under Security if you want to.')
      return `${moved} ${next}`
    }, 'sign-in', noticeSubject.signIn(r.providerId))
      .catch((err) => fastify.log.warn({ err }, 'telling someone their connection went failed'))
  }
  return rows.map(({ issuer: _, ...r }) => r)
}
