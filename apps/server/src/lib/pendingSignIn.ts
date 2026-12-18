import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { PendingProviderSignIn } from '@slandr/shared'
import { activeProviders } from './auth.js'
import type { CapturedProfile } from './signInProviders.js'
import { config } from '../config.js'

// A provider sign-in that couldn't finish (1.8, 1.9): who came back, kept
// for 10 minutes behind a cookie only this browser has, so the next page
// can say "Signed in to GitHub as …" and offer to create an account or to
// sign in and connect. Nothing is linked or created until they choose.

// On https its name is __Host-slandr_pending (0.10.0 K6, as the sign-in cookies since F3): Secure, Path=/, no Domain,
// so a site under the same parent domain can't set one of its own for this one to read (a page saying "Signed in to
// GitHub as" someone else). Only that name is read there; the plain name, which anyone under the parent can set, is
// ignored. On http, as before.
const HTTPS = config.BETTER_AUTH_URL.startsWith('https://')
const COOKIE = HTTPS ? '__Host-slandr_pending' : 'slandr_pending'
const TTL = 10 * 60
const key = (id: string) => `signin:pending:${id}`

const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: HTTPS ? '/' : '/api',
  secure: HTTPS,
}

export async function keepPending(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  found: { providerId: string; reason: 'new' | 'exists'; profile?: CapturedProfile; inviteCode: string | null },
) {
  const provider = activeProviders.find((p) => p.id === found.providerId)
  if (!provider || !found.profile) return
  const pending: PendingProviderSignIn = {
    provider,
    reason: found.reason,
    login: found.profile.login,
    name: found.profile.name,
    email: found.profile.email,
    emailVerified: found.profile.emailVerified === true,
    inviteCode: found.inviteCode,
  }
  const old = request.cookies[COOKIE]
  if (old) await fastify.redis.del(key(old))
  const id = randomBytes(24).toString('base64url')
  await fastify.redis.set(key(id), JSON.stringify(pending), 'EX', TTL)
  reply.setCookie(COOKIE, id, { ...cookieOptions, maxAge: TTL })
}

export async function readPending(fastify: FastifyInstance, request: FastifyRequest): Promise<PendingProviderSignIn | null> {
  const id = request.cookies[COOKIE]
  if (!id) return null
  const raw = await fastify.redis.get(key(id))
  return raw ? (JSON.parse(raw) as PendingProviderSignIn) : null
}

export async function clearPending(fastify: FastifyInstance, request: FastifyRequest, reply: FastifyReply) {
  const id = request.cookies[COOKIE]
  if (!id) return
  await fastify.redis.del(key(id))
  reply.clearCookie(COOKIE, cookieOptions)
}
