import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { AccessToken, TrackSource } from 'livekit-server-sdk'
import { config } from '../config.js'
import { roomService } from './voice.js'

/**
 * The video meter (0.10.0, K11; apps/meter): a hidden participant of the server's own in each call with anything
 * published, which counts what LiveKit forwards to it of each camera, screen and sound (never what LiveKit drops:
 * padding, retransmissions, a layer nobody asks for, or ingress junk) and reports it here.
 * It has no LiveKit key: it holds VIDEO_METER_SECRET and asks this server every 2 s (POST /api/voice/meter, signed)
 * which calls to be in, and gets a subscribe-only, hidden, one-room, ten-minute token for each. Being hidden, no app
 * lists it (livekit-client never sees it), but LiveKit still does: its listings, its counts and its webhooks name it,
 * so every place that reads those leaves it out (isMeter).
 */

/** The meter's identity in LiveKit: a hyphen no account id has (Better Auth's are letters and digits, or a UUID) */
export const METER_IDENTITY = 'slandr-meter'
// Each token the meter is minted carries a fresh identity, `slandr-meter-<random>` (round 1, N2): a token stolen and
// replayed collides with the meter's identity and kicks it (LiveKit's duplicate-identity), but the meter rejoins at its
// next ask under a new identity the thief can't predict, so the ping-pong can't be kept up without the secret. The
// hyphen and the `slandr-meter` prefix are ones no account id has: Better Auth's ids are letters and digits, a UUID is
// hex with its own shape. So every `slandr-meter` or `slandr-meter-…` identity is the server's own hidden listener.
export const METER_ID = /^slandr-meter(-[A-Za-z0-9_-]{1,40})?$/
export const isMeter = (identity: string | null | undefined) => !!identity && METER_ID.test(identity)
/** Without the meter, as a list of LiveKit's participants */
export const withoutMeter = <T extends { identity: string }>(listed: readonly T[]): T[] => listed.filter((p) => !isMeter(p.identity))

/**
 * What's done with a track the meter finds past its step (0.10.0, K11): taken down ('on'), taken down only past the
 * shares' ceiling or for its size or tiny packets and otherwise logged ('ceiling', lib/videoLimits.ts SHARE_CEILING), or
 * logged and counted ('watch'). A screen share's video follows VIDEO_METER_SHARES (ceiling unless set: WebKit doesn't
 * hold its maxBitrate); everything else, VIDEO_METER. VIDEO_METER=watch keeps everything to watching.
 */
export const meterModeFor = (source: TrackSource): 'on' | 'ceiling' | 'watch' =>
  config.VIDEO_METER !== 'on' ? 'watch' : source === TrackSource.SCREEN_SHARE ? config.VIDEO_METER_SHARES : 'on'

/**
 * The meter is expected: voice here, a secret set, and turned on (VIDEO_METER on or watch; off unless set, since 0.10.0's
 * k11f: the deploy/ scripts make the secret ahead, so turning it on is one step, and a secret alone is never "on")
 */
export const meterOn = () => config.VOICE && !!config.VIDEO_METER_SECRET && (config.VIDEO_METER === 'on' || config.VIDEO_METER === 'watch')

// Its state, all with an expiry: the calls to be in (written by the sweep, from LiveKit's own listing, and at each
// publish), the calls it says it's in, when it last asked, each request's nonce, the counts
export const METER_ROOMS_KEY = 'voicemeter:rooms'
export const METER_SOON_KEY = 'voicemeter:soon'
export const METER_IN_KEY = 'voicemeter:in'
export const METER_SEEN_KEY = 'voicemeter:seen'
export const METER_OVER_KEY = 'voicestat:meter-over'
export const METER_REPORTS_KEY = 'voicestat:meter-reports'
// Since when there has been a call for it to watch, without a break (the sweep's word; for Health, k11d)
export const METER_WANTED_KEY = 'voicemeter:wanted-since'
const nonceKey = (nonce: string) => `voicemeter:nonce:${nonce}`
const loggedKey = (track: string, layer: string) => `voicemeter:logged:${track}:${layer}`

/** How far a request's time may be from this server's, and how long its nonce is kept (longer, so none comes back) */
export const METER_SKEW_MS = 30_000
export const METER_NONCE_S = 60
/** A token the meter is given lasts this long; it asks again every 2 s, so it never runs out in a call it's in */
export const METER_TOKEN_S = 600
/** The calls to be in are as fresh as the sweep (5 s), kept a little longer; a call published into a moment ago too */
export const METER_ROOMS_S = 15

const NONCE = /^[A-Za-z0-9_-]{16,64}$/
const SIG = /^[0-9a-f]{64}$/

/** The signature a request carries: HMAC-SHA256 of "<time>.<nonce>.<body>" under the meter's secret, in hex */
export const meterSignature = (secret: string, time: string, nonce: string, body: string) => createHmac('sha256', secret).update(`${time}.${nonce}.${body}`).digest('hex')

/**
 * Whether a request is the meter's: signed with the secret over this very body, within METER_SKEW_MS of now, and a
 * nonce never seen in the last METER_NONCE_S (each is kept, so a request sent again is refused). Pure but for the nonce.
 */
export async function meterSigned(fastify: FastifyInstance, headers: Record<string, string | string[] | undefined>, body: string, now = Date.now()): Promise<boolean> {
  const secret = config.VIDEO_METER_SECRET
  if (!secret) return false
  const one = (h: string | string[] | undefined) => (Array.isArray(h) ? undefined : h)
  const time = one(headers['x-slandr-meter-time']), nonce = one(headers['x-slandr-meter-nonce']), sig = one(headers['x-slandr-meter-signature'])
  if (!time || !nonce || !sig || !/^\d{13}$/.test(time) || !NONCE.test(nonce) || !SIG.test(sig)) return false
  if (Math.abs(now - Number(time)) >= METER_SKEW_MS) return false
  const want = Buffer.from(meterSignature(secret, time, nonce, body), 'hex')
  if (!timingSafeEqual(want, Buffer.from(sig, 'hex'))) return false
  // Only now, so nobody without the secret can fill Redis with nonces
  return (await fastify.redis.set(nonceKey(nonce), '1', 'EX', METER_NONCE_S, 'NX')) === 'OK'
}

/**
 * The meter holds every layer of a call's video all the time, one hidden listener a layer (high, medium, low), the
 * first taking the sound too (0.10.0 K11 fix 2, R2-B1: LiveKit forwards a subscriber one layer, so a lie confined to a
 * lower one was never seen). Each listener is its own identity, with its own token.
 */
export const METER_LAYERS = 3
/** The tokens for one call, one a layer the meter holds */
export const meterTokens = (room: string) => Promise.all(Array.from({ length: METER_LAYERS }, () => meterToken(room)))

/**
 * The token attribute that tells Slandr's LiveKit (docker/livekit, k11d-lk) a listener is the meter's: with the hidden
 * grant, no publishing and a slandr-meter- identity, it leaves the listener out of dynacast (no camera sends a layer for
 * it alone) and keeps it from asking for keyframes. Only meterToken mints it; no person's token carries it.
 */
export const METER_ATTRIBUTE = 'slandr.meter'

/** A token for one call: subscribe only, hidden, nothing to publish or send, no name, METER_TOKEN_S */
export async function meterToken(room: string): Promise<string> {
  const at = new AccessToken(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, { identity: `${METER_IDENTITY}-${randomBytes(9).toString('base64url')}`, ttl: METER_TOKEN_S, attributes: { [METER_ATTRIBUTE]: '1' } })
  at.addGrant({ room, roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, canUpdateOwnMetadata: false, hidden: true })
  return at.toJwt()
}

// Which LiveKit the meter found (its ask says, from LiveKit's own answer to its join; k11d-lk): 'slandr', Slandr's own
// image, which leaves the meter's listeners out of dynacast, so the meter is in every call with anything published at no
// cost to anyone's upload; 'stock', any other (LiveKit elsewhere, LiveKit Cloud, an instance not updated yet), where a
// listener holding a layer makes the camera send it, so the meter is only in calls with someone besides a lone person
// (trimmed: a lie nobody receives harms nobody). Not known yet (its first call): as 'stock'.
export const METER_LIVEKIT_KEY = 'voicemeter:livekit'
export type MeterLiveKit = 'slandr' | 'stock'
export async function meterLiveKit(fastify: FastifyInstance): Promise<MeterLiveKit | null> {
  const v = await fastify.redis.get(METER_LIVEKIT_KEY).catch(() => null)
  return v === 'slandr' || v === 'stock' ? v : null
}
/**
 * Whether the meter is sent to a call: anything published, and with any LiveKit but Slandr's, two people or more there
 * (`people` not counting the meter's own listeners)
 */
export const meterWants = (livekit: MeterLiveKit | null, people: number, publishers: number) => publishers > 0 && (livekit === 'slandr' || people >= 2)
/** The people LiveKit counts in a room, less the meter's own listeners there */
export const peopleIn = (room: { name: string; numParticipants: number }, metered: ReadonlySet<string>) => Math.max(0, room.numParticipants - (metered.has(room.name) ? METER_LAYERS : 0))

/** The sweep's list of calls with anything published (lib/talk.ts sweepOnce: LiveKit's own listing, no new call) */
export async function setMeterRooms(fastify: FastifyInstance, rooms: readonly string[]) {
  if (!meterOn()) return
  const m = fastify.redis.multi().set(METER_ROOMS_KEY, JSON.stringify(rooms), 'EX', METER_ROOMS_S)
  // Health's "isn't answering" counts from the first sweep that found a call for it, and starts again after none
  if (rooms.length) m.set(METER_WANTED_KEY, String(Date.now()), 'EX', 86_400, 'NX').expire(METER_WANTED_KEY, 86_400)
  else m.del(METER_WANTED_KEY)
  await m.exec()
}

/** A call to watch has gone on this long before Health says the meter isn't answering (a minute) */
export const METER_SILENT_CALL_MS = 60_000
/** …and the meter hasn't asked in this long (it asks every 2 s), so Health says so within about 70 s of it stopping */
export const METER_SILENT_ASK_MS = 50_000
/**
 * Whether Health should say the video meter isn't answering (pure): it's expected, a call it should watch has gone on
 * a minute, and it hasn't asked in METER_SILENT_ASK_MS (or ever since that call began)
 */
export function meterSilent(now: number, expected: boolean, seen: number | null, wantedSince: number | null): boolean {
  if (!expected || !wantedSince || now - wantedSince < METER_SILENT_CALL_MS) return false
  return !seen || now - seen > METER_SILENT_ASK_MS
}
/** meterSilent, read from Redis */
export async function meterSilentNow(fastify: FastifyInstance): Promise<boolean> {
  const [seen, since] = await fastify.redis.mget(METER_SEEN_KEY, METER_WANTED_KEY).catch(() => [null, null])
  return meterSilent(Date.now(), meterOn(), seen ? Number(seen) : null, since ? Number(since) : null)
}
/**
 * A call just published into, or joined (the webhook): the meter is in it at its next ask, not the next sweep's, when it
 * wants it (meterWants: with any LiveKit but Slandr's, LiveKit's count of the room is read)
 */
export async function meterSoonIfWanted(fastify: FastifyInstance, room: string) {
  if (!meterOn()) return
  const livekit = await meterLiveKit(fastify)
  if (livekit !== 'slandr') {
    const listed = (await roomService()?.listRooms([room]).catch(() => []))?.[0]
    if (!listed || !meterWants(livekit, peopleIn(listed, await meterIn(fastify)), listed.numPublishers)) return
  }
  await meterSoon(fastify, room)
}
/** A call the meter is to be in at its next ask */
export async function meterSoon(fastify: FastifyInstance, room: string) {
  if (!meterOn()) return
  // each call by when it was published into, so one stays only METER_ROOMS_S however often others are
  const now = Date.now()
  await fastify.redis.multi().zadd(METER_SOON_KEY, now, room).zremrangebyscore(METER_SOON_KEY, 0, now - METER_ROOMS_S * 1000).expire(METER_SOON_KEY, METER_ROOMS_S).exec()
}
/** A room the meter should no longer be sent to (a deleted channel, 0.10.0 K11 fix 1 N1): out of both keys at once. */
export async function forgetMeterRoom(fastify: FastifyInstance, room: string) {
  const raw = await fastify.redis.get(METER_ROOMS_KEY)
  const m = fastify.redis.multi().zrem(METER_SOON_KEY, room)
  if (raw) {
    let swept: string[]
    try { swept = (JSON.parse(raw) as string[]).filter((r) => typeof r === 'string' && r !== room) } catch { swept = [] }
    m.set(METER_ROOMS_KEY, JSON.stringify(swept), 'KEEPTTL')
  }
  await m.exec()
}

export async function meterRooms(fastify: FastifyInstance): Promise<string[]> {
  const [raw, soon] = await Promise.all([fastify.redis.get(METER_ROOMS_KEY), fastify.redis.zrangebyscore(METER_SOON_KEY, Date.now() - METER_ROOMS_S * 1000, '+inf')])
  let swept: string[] = []
  try { swept = raw ? (JSON.parse(raw) as string[]).filter((r) => typeof r === 'string') : [] } catch { /* none */ }
  return [...new Set([...swept, ...soon])]
}
/**
 * The meter for Health (k11d-lk): 'off' (VIDEO_METER off, as it is unless set, no secret, or no calls here), 'quiet' (on, but it hasn't
 * asked in two minutes: not running, or it can't reach the server), or running with Slandr's LiveKit ('slandr'),
 * another ('stock'), or not known yet ('unknown': it hasn't joined a call since it started)
 */
export async function meterState(fastify: FastifyInstance): Promise<'off' | 'quiet' | 'slandr' | 'stock' | 'unknown'> {
  if (!meterOn()) return 'off'
  const seen = Number(await fastify.redis.get(METER_SEEN_KEY).catch(() => null))
  if (!seen || Date.now() - seen > 120_000) return 'quiet'
  return (await meterLiveKit(fastify)) ?? 'unknown'
}

/** The calls the meter said at its last ask it's in (Health counts people less these) */
export async function meterIn(fastify: FastifyInstance): Promise<Set<string>> {
  const raw = await fastify.redis.get(METER_IN_KEY).catch(() => null)
  try { return new Set(raw ? (JSON.parse(raw) as string[]) : []) } catch { return new Set() }
}

// Who in a call has a meter's identity (from LiveKit's webhooks), and which of them the meter says are its own (its
// last ask). A token is good for ten minutes and LiveKit checks it only at the join, so one held by anyone but the meter
// would listen to the whole call (round 2, S3): anyone with a meter's identity the meter doesn't name as its own is
// taken out, at the meter's next ask and at their join.
const presentKey = (room: string) => `voicemeter:present:${room}`
const meKey = (room: string) => `voicemeter:me:${room}`
// Every identity the meter has named as its own in a call within its tokens' life (0.10.0 k11f, finding 8): when
// LiveKit restarts under a call, the meter's SDK resumes its old listeners while the meter has asked for new ones, and
// those old ones are taken out as anyone's would be, but said as what they are rather than as a stranger
const wasKey = (room: string) => `voicemeter:was:${room}`
/** The meter's own identities in a call are as fresh as its last ask (every 2 s), kept a little longer */
const METER_ME_S = 10
const PRESENT_S = 24 * 60 * 60
/** …and remembered as once its own for a quarter of an hour (its tokens are good for ten minutes) */
const METER_WAS_S = 15 * 60

/** The operator's line for a meter identity taken out of a call (pure): its own old listener, or anyone else's */
export function strangerLine(wasOwn: boolean): { level: 'info' | 'warn'; msg: string } {
  return wasOwn
    ? { level: 'info', msg: 'the video meter: one of its own earlier listeners came back into the call (LiveKit restarted?) and was taken out; the meter listens there under new ones' }
    : { level: 'warn', msg: 'the video meter: a listener with a meter\'s identity that the meter doesn\'t name as its own was taken out of the call' }
}

/** Takes out of a call each of these meter identities, with a line for the operator */
async function takeOutStrangers(fastify: FastifyInstance, room: string, ids: readonly string[], when: string) {
  if (!ids.length) return
  const service = roomService()
  const was = await fastify.redis.smismember(wasKey(room), ...ids).catch(() => ids.map(() => 0))
  for (const [i, id] of ids.entries()) {
    await service?.removeParticipant(room, id).catch(() => {})
    const line = strangerLine(was[i] === 1)
    fastify.log[line.level]({ channelId: room, identity: id, when }, line.msg)
  }
  await fastify.redis.srem(presentKey(room), ...ids)
}

/** LiveKit says a meter's identity joined or left a call (the webhook). One the meter's last ask didn't name there, while it named others, is taken out. */
export async function meterSeen(fastify: FastifyInstance, room: string, identity: string, joined: boolean) {
  if (!joined) {
    await fastify.redis.srem(presentKey(room), identity)
    return
  }
  const [, , [, me]] = (await fastify.redis.multi().sadd(presentKey(room), identity).expire(presentKey(room), PRESENT_S).get(meKey(room)).exec()) as [unknown, unknown, [unknown, string | null]]
  let own: string[] = []
  try { own = me ? (JSON.parse(me) as string[]) : [] } catch { /* none */ }
  if (own.length && !own.includes(identity)) await takeOutStrangers(fastify, room, [identity], 'join')
}

/**
 * The meter's ask: the calls it's in, with its own identities in each. Anyone else there with a meter's identity is
 * taken out. A call it's to join now (its tokens in this answer) forgets the identities named for it before, so the
 * new ones aren't taken for strangers as they join.
 */
export async function meterOwn(fastify: FastifyInstance, inCalls: readonly { room: string; me: readonly string[] }[], joining: readonly string[]) {
  const r = fastify.redis
  if (joining.length) await r.del(...joining.map(meKey))
  const named = inCalls.filter((x) => x.me.length)
  if (!named.length) return
  const m = r.multi()
  for (const x of named) m.set(meKey(x.room), JSON.stringify(x.me), 'EX', METER_ME_S).smembers(presentKey(x.room)).sadd(wasKey(x.room), ...x.me).expire(wasKey(x.room), METER_WAS_S)
  const got = (await m.exec()) ?? []
  for (let i = 0; i < named.length; i++) {
    const present = (got[i * 4 + 1]?.[1] as string[] | undefined) ?? []
    const own = new Set(named[i]!.me)
    await takeOutStrangers(fastify, named[i]!.room, present.filter((id) => !own.has(id)), 'ask')
  }
}

/** LiveKit's source names, as the meter sends them */
export const SOURCES: Record<string, TrackSource> = {
  CAMERA: TrackSource.CAMERA, SCREEN_SHARE: TrackSource.SCREEN_SHARE, MICROPHONE: TrackSource.MICROPHONE, SCREEN_SHARE_AUDIO: TrackSource.SCREEN_SHARE_AUDIO,
}

/** Logged once a minute a track and layer, however many reports say it */
export async function firstInAMinute(fastify: FastifyInstance, track: string, layer: string) {
  return (await fastify.redis.set(loggedKey(track, layer), '1', 'EX', 60, 'NX')) === 'OK'
}
