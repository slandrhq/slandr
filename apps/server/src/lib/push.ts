import type { FastifyInstance } from 'fastify'
import webpush from 'web-push'
import { and, eq, gt, inArray, isNull } from 'drizzle-orm'
import { instanceSettings, pushSubscriptions, session, user, type getDb } from '../db/index.js'
import type { Translate } from '@slandr/shared'
import { wordsFor } from './i18n.js'
import { config } from '../config.js'
import { getInstanceSettings } from './instance.js'
import { decryptSecret, encryptSecret } from './secrets.js'
import { IDLE_KEY, PRESENCE_KEY } from '../socket/handlers/presence.js'

type Db = ReturnType<typeof getDb>

export const VAPID_SECRET = 'vapid-private-key'

/**
 * What a push notification carries (0.7.1): who and where, never the
 * message. The push services (Google's, Apple's, Mozilla's) pass it on
 * encrypted, but a DM can be end-to-end encrypted (0.9.2, a switch on each
 * conversation), and the text doesn't travel this way whether it is or not.
 */
export interface PushPayload {
  title: string
  body: string
  // One per channel on the device, replaced by the next
  tag: string
  // Where clicking it goes, in the app
  url: string
  icon: string | null
  // A call in a DM or a group (0.9.18, part two): 'ring' (it rings: Decline and Answer where the system shows
  // buttons, the sound unless `silent`), 'ring-end' (it stopped: replaces the ring with this, always something:
  // a short note). `channelId` for Decline; `video` rings as a video call.
  kind?: 'ring' | 'ring-end'
  silent?: boolean
  // A ring-end that goes by itself after a few seconds (it must still show: see the service worker)
  brief?: boolean
  channelId?: string
  video?: boolean
  // A ring: its one-time token for Answer, and whose ring it is (Decline checks the signed-in account is theirs)
  answerToken?: string
  userId?: string
  // A ring's buttons in the language of whoever it rings (0.9.20): the service worker has no words of its own
  words?: { answer: string; decline: string }
}

/** Each person's words for what's pushed to them (0.9.20): their language, else the instance's */
export async function wordsOfUsers(db: Db, ids: string[]): Promise<(id: string) => Translate> {
  const rows = ids.length ? await db.select({ id: user.id, language: user.language }).from(user).where(inArray(user.id, ids)) : []
  const by = new Map(rows.map((r) => [r.id, wordsFor(r)]))
  return (id) => by.get(id) ?? wordsFor(null)
}

let cached: { publicKey: string; privateKey: string } | null = null

/**
 * This instance's VAPID keys, made the first time anyone needs them, so an
 * upgrade needs no setup. If BETTER_AUTH_SECRET changed, the private key
 * can't be read: new keys, and every device turns push on again (their
 * subscriptions were for the old key).
 */
export async function vapidKeys(db: Db): Promise<{ publicKey: string; privateKey: string }> {
  if (cached) return cached
  const s = await getInstanceSettings(db)
  const privateKey = decryptSecret(s.vapidPrivateKey, VAPID_SECRET)
  if (s.vapidPublicKey && privateKey) return (cached = { publicKey: s.vapidPublicKey, privateKey })
  const keys = webpush.generateVAPIDKeys()
  const replaced = await db.transaction(async (tx) => {
    // Only if nobody else made them meanwhile.
    const [row] = await tx
      .update(instanceSettings)
      .set({ vapidPublicKey: keys.publicKey, vapidPrivateKey: encryptSecret(keys.privateKey, VAPID_SECRET) })
      .where(and(eq(instanceSettings.id, 1), s.vapidPublicKey ? eq(instanceSettings.vapidPublicKey, s.vapidPublicKey) : isNull(instanceSettings.vapidPublicKey)))
      .returning({ id: instanceSettings.id })
    if (row && s.vapidPublicKey) await tx.delete(pushSubscriptions)
    return !!row
  })
  return replaced ? (cached = keys) : vapidKeys(db)
}

// Who the push services can contact about this instance's pushes: its
// address, or (on http, in development) a placeholder.
export const pushSubject = () => config.CLIENT_URL.startsWith('https://') ? config.CLIENT_URL : 'mailto:push@localhost'

/**
 * Whether someone is using Slandr right now: a tab or app open somewhere
 * that isn't idle (5.11). Then the notification reaches them there, and
 * their other devices stay quiet.
 */
async function activeNow(fastify: FastifyInstance, userIds: string[]) {
  if (userIds.length === 0) return new Set<string>()
  const [counts, idle] = await Promise.all([
    fastify.redis.hmget(PRESENCE_KEY, ...userIds),
    fastify.redis.hmget(IDLE_KEY, ...userIds),
  ])
  return new Set(userIds.filter((_, i) => Number(counts[i] ?? 0) > Number(idle[i] ?? 0)))
}

/**
 * Send push notifications to the devices of people who aren't in Slandr
 * right now. Gone subscriptions (the browser dropped them) are deleted.
 * Never throws: a push failing doesn't touch the message.
 */
export async function sendPush(fastify: FastifyInstance, pushes: { userId: string; payload: PushPayload; topic: string }[], options: {
  // A ring (0.9.18): every device of theirs, whether or not they're in Slandr elsewhere (a phone in a pocket rings
  // while the computer is open), kept only as long as it rings
  everyDevice?: boolean
  ttl?: number
} = {}) {
  try {
    if (pushes.length === 0) return
    const active = options.everyDevice ? new Set<string>() : await activeNow(fastify, [...new Set(pushes.map((p) => p.userId))])
    const away = pushes.filter((p) => !active.has(p.userId))
    if (away.length === 0) return
    const subs = await fastify.db
      .select({ userId: pushSubscriptions.userId, endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth })
      .from(pushSubscriptions)
      .innerJoin(session, eq(pushSubscriptions.sessionId, session.id))
      .where(and(inArray(pushSubscriptions.userId, away.map((p) => p.userId)), gt(session.expiresAt, new Date())))
    if (subs.length === 0) return
    const byUser = new Map(away.map((p) => [p.userId, p]))
    const gone: string[] = []
    await Promise.allSettled(subs.map(async (s) => {
      const push = byUser.get(s.userId)!
      const status = await deliverPush(fastify.db, s, push.payload, push.topic, options.ttl).catch(() => 0)
      if (status === 404 || status === 410) gone.push(s.endpoint)
      else if (status < 200 || status >= 300) fastify.log.warn({ status, host: new URL(s.endpoint).host }, 'push notification failed')
    }))
    if (gone.length > 0) await fastify.db.delete(pushSubscriptions).where(inArray(pushSubscriptions.endpoint, gone))
  } catch (err) {
    fastify.log.error(err, 'push notifications failed')
  }
}

// The browsers' push services. The server sends to whatever address a
// subscription names, so only these: never a machine on this network.
const PUSH_SERVICES = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com']
export function isPushService(endpoint: string) {
  const url = new URL(endpoint)
  // The integration tests' stand-in push service (PUSH_TEST_ENDPOINTS).
  if (config.PUSH_TEST_ENDPOINTS === 'on' && url.protocol === 'http:' && url.hostname === 'localhost') return true
  return url.protocol === 'https:' && PUSH_SERVICES.some((s) => url.hostname === s || url.hostname.endsWith(`.${s}`))
}

/**
 * Send one push and return the push service's answer (201 when taken).
 * web-push encrypts it and signs the request; fetch sends it, never
 * following a redirect.
 */
export async function deliverPush(db: Db, sub: { endpoint: string; p256dh: string; auth: string }, payload: PushPayload, topic?: string, ttl = 24 * 60 * 60) {
  const keys = await vapidKeys(db)
  const request = webpush.generateRequestDetails({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
    vapidDetails: { subject: pushSubject(), publicKey: keys.publicKey, privateKey: keys.privateKey },
    // Kept a day for a phone that's off (a ring only as long as it rings); a
    // newer one for the same channel replaces it while it waits.
    TTL: ttl,
    urgency: 'high',
    ...(topic && { topic }),
  })
  const headers = { ...request.headers } as Record<string, string>
  delete headers['Content-Length']
  const res = await fetch(request.endpoint, { method: request.method, headers, body: new Uint8Array(request.body), redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  return res.status
}

/** A push's topic: one per channel (at most 32 URL-safe characters). */
export const pushTopic = (channelId: string) => channelId.replace(/-/g, '').slice(0, 32)
