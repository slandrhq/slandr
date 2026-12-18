import type { FastifyInstance } from 'fastify'
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import {
  DM_RING_SECONDS, SocketEvents,
  type CallDevice, type CallLine, type DmCall, type DmCallRing, type DmCallRingEnded, type DmCallState, type FriendCall, type GroupEvent, type RingSetting, type VoiceParticipant
} from '@slandr/shared'
import { channels, dmParticipants, friends, messages, user } from '../db/index.js'
import { config } from '../config.js'
import { avatarOf } from './avatar.js'
import { reopenConversation } from './dms.js'
import { dmsChanged, participantIds } from './groups.js'
import { areFriends, blockedEitherWay, dmBlocked } from './people.js'
import { readsChanged } from './reads.js'
import { withinLimit } from './rateLimit.js'
import { pushTopic, sendPush, wordsOfUsers, type PushPayload } from './push.js'
import { userRoom } from '../socket/handlers/presence.js'
import { currentChannelOf, participantsIn, roomService, setDmCallHooks, voiceLeft } from './voice.js'
import { every, type Sweep } from './sweeps.js'

// ------------------------------------------------------------------
// Calls in DMs and groups (0.9.18, part two). The call itself is a LiveKit
// room named by the conversation, like a voice channel's (lib/voice.ts);
// this is the rest: ringing every app and device of the people it's for,
// the 20 seconds after which it's a missed call, and the call's line in the
// conversation ("Call · 12 min", "Missed call from Mara").
//
// Kept in Redis, outside voice:* (which a restart rebuilds from LiveKit):
//   dmcall:<conversation>            the call (JSON, made once: SET NX)
//   dmcall:<conversation>:ringing    who is being rung, until when (a sorted set)
//   dmcall:<conversation>:rung       everyone it rang
//   dmcall:<conversation>:declined   who declined
//   dmcall:<conversation>:answered   who asked to be in it (answering, or Join)
//   dmcall:<conversation>:joined     who has been in its room
//   dmcall:<conversation>:ringer     who rang whom again from a group's call (a hash), else it's the caller
//   dmcall:<conversation>:alone      a DM's call left with one person in it: since when (it ends 3 minutes on)
//   dmcall:<conversation>:answer:<t> a ring's one-time token for its push notification's Answer
//   dmcall:open                      the conversations with a call
// Each expires within a day (kept fresh while the call runs), so nothing lingers if a server node stops. Every node
// looks over dmcall:open every few seconds (a claim keeps two from doing one call at once), so a ring ends on time
// whichever node started it, and a call left behind by a restart ends.
// A decline isn't told to the caller of a DM: it reads as no answer. Who
// rang is never said either, so a call never shows that you're online
// (Invisible still rings). A muted conversation rings quietly, and its
// missed call doesn't notify. A DM's call nobody answers is a missed call
// after 20 seconds; a group's runs while anyone is in it.
// ------------------------------------------------------------------

interface StoredCall {
  id: string
  startedBy: string
  startedAt: string
  video: boolean
  messageId: string
  group: boolean
  // When the first ring stops: past it with nobody answered, the call is a missed call
  ringUntil: number
  // Encrypted end to end (0.9.18 to 0.10.2): started in an encrypted conversation. 1.0.0 starts none; one stored before
  // the update ends when someone joins it again (routes/dms/calls.ts)
  encrypted?: boolean
}

const callKey = (channelId: string) => `dmcall:${channelId}`
type SetName = 'ringing' | 'rung' | 'declined' | 'answered' | 'joined' | 'ringer' | 'alone' | 'rangout' | 'dropped'
const NAMES: SetName[] = ['ringing', 'rung', 'declined', 'answered', 'joined', 'ringer', 'alone', 'rangout', 'dropped']
const setKey = (channelId: string, name: SetName) => `dmcall:${channelId}:${name}`
const endKey = (channelId: string) => `dmcall:${channelId}:ending`
const answerKey = (channelId: string, token: string) => `dmcall:${channelId}:answer:${token}`
// After a decline, Ring again leaves them be for two minutes
const coolKey = (channelId: string, userId: string) => `dmcall-cool:${channelId}:${userId}`
const OPEN = 'dmcall:open'
// A call nobody is in this long after its ring ends (everyone who answered failed to connect) is over
const EMPTY_GRACE_MS = 30_000
// Every key of a call lives a day at most, kept fresh while the call runs
const KEEP_S = 24 * 3600

export const ringMs = () => (config.DM_RING_SECONDS ?? DM_RING_SECONDS) * 1000
const aloneMs = () => (config.DM_CALL_ALONE_SECONDS ?? 180) * 1000

/** Keep a call's keys a day from now. */
async function keep(fastify: FastifyInstance, channelId: string) {
  const multi = fastify.redis.multi().expire(callKey(channelId), KEEP_S)
  for (const n of NAMES) multi.expire(setKey(channelId, n), KEEP_S)
  await multi.exec()
}
const forget = (channelId: string) => [callKey(channelId), ...NAMES.map((n) => setKey(channelId, n))]

async function readCall(fastify: FastifyInstance, channelId: string): Promise<StoredCall | null> {
  const raw = await fastify.redis.get(callKey(channelId))
  return raw ? (JSON.parse(raw) as StoredCall) : null
}

/** The people in a conversation who could be in its call: not deactivated, not bots. */
async function conversationPeople(fastify: FastifyInstance, channelId: string) {
  return fastify.db
    .select({ id: user.id, name: user.name, image: avatarOf(user), bot: user.isBot, mutedUntil: dmParticipants.mutedUntil })
    .from(dmParticipants)
    .innerJoin(user, eq(user.id, dmParticipants.userId))
    .where(and(eq(dmParticipants.channelId, channelId), isNull(user.deactivatedAt)))
}

const mutedNow = (until: Date | null) => !!until && until.getTime() > Date.now()

/**
 * Whether someone takes calls from someone else (Privacy → Who can ring you): null when they do, else why not.
 * A block either way stops it, whatever the setting says.
 */
export async function ringRefusal(fastify: FastifyInstance, callerId: string, calleeId: string): Promise<null | 'blocked' | 'friends' | 'nobody'> {
  if (await blockedEitherWay(fastify.db, callerId, calleeId)) return 'blocked'
  const [row] = await fastify.db.select({ ringFrom: user.ringFrom }).from(user).where(eq(user.id, calleeId)).limit(1)
  const setting = (row?.ringFrom ?? 'everyone') as RingSetting
  if (setting === 'nobody') return 'nobody'
  if (setting === 'friends' && !(await areFriends(fastify.db, callerId, calleeId))) return 'friends'
  return null
}

/** Whether anyone besides the caller has answered or been in the call. */
async function answeredBy(fastify: FastifyInstance, channelId: string, call: StoredCall) {
  const [answered, joined] = await Promise.all([fastify.redis.smembers(setKey(channelId, 'answered')), fastify.redis.smembers(setKey(channelId, 'joined'))])
  return [...new Set([...answered, ...joined])].filter((id) => id !== call.startedBy)
}

/** The call as its people are told it. A DM's never says who is being rung or who declined. */
async function shown(fastify: FastifyInstance, channelId: string, call: StoredCall): Promise<DmCall> {
  const [ringing, declined, others] = await Promise.all([
    fastify.redis.zrange(setKey(channelId, 'ringing'), 0, -1, 'WITHSCORES'),
    fastify.redis.smembers(setKey(channelId, 'declined')),
    answeredBy(fastify, channelId, call),
  ])
  const scores: number[] = []
  const who: string[] = []
  for (let i = 0; i < ringing.length; i += 2) { who.push(ringing[i]); scores.push(Number(ringing[i + 1])) }
  // A DM rings until its time is up or it's answered, the same whether a device rang, declined or not
  const until = call.group ? (scores.length ? Math.max(...scores) : null) : !others.length && Date.now() < call.ringUntil ? call.ringUntil : null
  const alone = call.group ? null : await fastify.redis.get(setKey(channelId, 'alone'))
  return {
    channelId, startedBy: call.startedBy, startedAt: call.startedAt, video: call.video,
    ringingUntil: until ? new Date(until).toISOString() : null,
    ringing: call.group ? who : [],
    declined: call.group ? declined : [],
    aloneUntil: alone ? new Date(Number(alone) + aloneMs()).toISOString() : null,
    encrypted: !!call.encrypted,
  }
}

/** The call in a conversation now, as its people see it, or null. */
export async function callIn(fastify: FastifyInstance, channelId: string): Promise<DmCall | null> {
  const call = await readCall(fastify, channelId)
  return call ? shown(fastify, channelId, call) : null
}

/** The calls in these conversations, with who is in each. */
export async function callsIn(fastify: FastifyInstance, channelIds: string[]) {
  if (!channelIds.length) return { calls: [] as DmCall[], participants: {} as Record<string, VoiceParticipant[]> }
  const open = new Set(await fastify.redis.smembers(OPEN))
  const calls: DmCall[] = []
  const participants: Record<string, VoiceParticipant[]> = {}
  for (const id of channelIds.filter((c) => open.has(c))) {
    const call = await callIn(fastify, id)
    if (!call) continue
    calls.push(call)
    const people = await participantsIn(fastify, id, null)
    if (people.length) participants[id] = people
  }
  return { calls, participants }
}

/** What rings for this person now (a page that loaded or reconnected while it rang). */
export async function ringsFor(fastify: FastifyInstance, userId: string, channelIds: string[]): Promise<DmCallRing[]> {
  const out: DmCallRing[] = []
  const open = new Set(await fastify.redis.smembers(OPEN))
  for (const channelId of channelIds.filter((c) => open.has(c))) {
    const call = await readCall(fastify, channelId)
    const until = call ? await fastify.redis.zscore(setKey(channelId, 'ringing'), userId) : null
    if (!call || !until || Number(until) <= Date.now()) continue
    const from = (await fastify.redis.hget(setKey(channelId, 'ringer'), userId)) ?? call.startedBy
    const ring = await ringOf(fastify, channelId, call, from, [userId], Number(until))
    if (ring[0]) out.push(ring[0].ring)
  }
  return out
}

/** Tell a conversation's people how its call is now (or that it ended). */
async function announce(fastify: FastifyInstance, channelId: string, state: Omit<DmCallState, 'channelId'>) {
  const ids = await participantIds(fastify.db, channelId)
  if (ids.length) fastify.io.to(ids.map(userRoom)).emit(SocketEvents.DM_CALL, { channelId, ...state } satisfies DmCallState)
}
const announceNow = async (fastify: FastifyInstance, channelId: string) => {
  const call = await readCall(fastify, channelId)
  if (call) await announce(fastify, channelId, { call: await shown(fastify, channelId, call) })
}

/** The ring cards (and pushes) for these people, from `fromId`. */
async function ringOf(fastify: FastifyInstance, channelId: string, call: StoredCall, fromId: string, userIds: string[], until: number) {
  const [conversation] = await fastify.db.select({ name: channels.name, isGroup: channels.isGroup }).from(channels).where(eq(channels.id, channelId)).limit(1)
  const people = await conversationPeople(fastify, channelId)
  const from = people.find((p) => p.id === fromId)
  const fromShown = { id: fromId, name: from?.name ?? 'Someone', image: from?.image ?? null }
  return userIds.flatMap((id) => {
    const person = people.find((p) => p.id === id)
    if (!person) return []
    const group = conversation?.isGroup ? { name: conversation.name, people: people.filter((p) => p.id !== id).map((p) => p.name) } : null
    const ring: DmCallRing = { channelId, from: fromShown, group, video: call.video, until: new Date(until).toISOString(), silent: mutedNow(person.mutedUntil) }
    return [{ userId: id, ring }]
  })
}

/** Ring these people on every app and device they have open, and push to the installed app. */
async function ring(fastify: FastifyInstance, channelId: string, call: StoredCall, fromId: string, userIds: string[], until: number) {
  const rings = await ringOf(fastify, channelId, call, fromId, userIds, until)
  const pushes: { userId: string; payload: PushPayload; topic: string }[] = []
  // Each in their own language (0.9.20), the ring's buttons too
  const wordsOf = await wordsOfUsers(fastify.db, rings.map((r) => r.userId))
  for (const { userId, ring } of rings) {
    fastify.io.to(userRoom(userId)).emit(SocketEvents.DM_CALL_RING, ring)
    const t = wordsOf(userId)
    // Its notification's Answer opens the call with a token only this person can use, once: a link alone joins nothing
    const token = randomBytes(18).toString('base64url')
    await fastify.redis.set(answerKey(channelId, token), `${userId}:${call.id}`, 'EX', Math.ceil((until - Date.now()) / 1000) + 120)
    pushes.push({
      userId,
      topic: pushTopic(channelId),
      payload: {
        title: t('{{name}} is calling', { name: ring.from.name }),
        body: ring.group ? (ring.group.name ? t('In {{group}} · tap to answer in Slandr', { group: ring.group.name }) : t('In your group · tap to answer in Slandr')) : t('Tap to answer in Slandr'),
        tag: `call-${channelId}`, url: `/dms/${channelId}`, icon: ring.from.image,
        kind: 'ring', silent: ring.silent, channelId, video: call.video, answerToken: token, userId,
        words: { answer: t('Answer'), decline: t('Decline') },
      },
    })
  }
  void sendPush(fastify, pushes, { everyDevice: true, ttl: Math.max(1, Math.ceil((until - Date.now()) / 1000)) })
}

/**
 * Stop ringing for these people (every app and device), and say why. The ring's push is replaced by a short quiet
 * one that goes by itself ("Answered on your phone", "Declined", "Call ended"): a push must always show something,
 * or the browser takes push away (Safari) or spends its allowance on it. A missed call's own push replaces it instead.
 */
async function ringEnded(fastify: FastifyInstance, channelId: string, userIds: string[], why: DmCallRingEnded['why'], device?: CallDevice) {
  for (const id of userIds) fastify.io.to(userRoom(id)).emit(SocketEvents.DM_CALL_RING_ENDED, { channelId, why, ...(device && { device }) } satisfies DmCallRingEnded)
  if (why === 'missed') return
  // Each in their own language (0.9.20); the device as a whole sentence each
  const wordsOf = await wordsOfUsers(fastify.db, userIds)
  void sendPush(fastify, userIds.map((userId) => {
    const t = wordsOf(userId)
    const title = why === 'answered'
      ? (device === 'phone' ? t('Answered on your phone') : device === 'computer' ? t('Answered on your computer') : t('Answered on your other device'))
      : why === 'declined' ? t('Call declined') : t('Call ended')
    const body = why === 'answered' ? t('Ringing stopped here.') : ''
    return { userId, topic: pushTopic(channelId), payload: { title, body, tag: `call-${channelId}`, url: `/dms/${channelId}`, icon: null, kind: 'ring-end' as const, silent: true, brief: true } }
  }), { everyDevice: true, ttl: 60 })
}

/**
 * A missed call for these people (0.9.18): a notification and a push ("Missed call from Mara"), the push in place
 * of the ring's. Not in a conversation they muted: there the ring's push just goes.
 */
async function missed(fastify: FastifyInstance, channelId: string, call: StoredCall, userIds: string[]) {
  if (!userIds.length) return
  const people = await conversationPeople(fastify, channelId)
  const [conversation] = await fastify.db.select({ name: channels.name, isGroup: channels.isGroup }).from(channels).where(eq(channels.id, channelId)).limit(1)
  const caller = people.find((p) => p.id === call.startedBy)
  const pushes: { userId: string; payload: PushPayload; topic: string }[] = []
  const wordsOf = await wordsOfUsers(fastify.db, userIds)
  for (const id of userIds) {
    const person = people.find((p) => p.id === id)
    if (!person) continue
    // In their language (0.9.20)
    const t = wordsOf(id)
    const author = { id: call.startedBy, name: caller?.name ?? t('Someone'), image: caller?.image ?? null }
    // Muted: it doesn't notify; its ring's push becomes a quiet note that goes by itself (a push must show something)
    if (mutedNow(person.mutedUntil)) {
      pushes.push({ userId: id, topic: pushTopic(channelId), payload: { title: t('Missed call'), body: '', tag: `call-${channelId}`, url: `/dms/${channelId}`, icon: null, kind: 'ring-end', silent: true, brief: true } })
      continue
    }
    pushes.push({
      userId: id, topic: pushTopic(channelId),
      payload: { title: caller ? t('Missed call from {{name}}', { name: author.name }) : t('Missed call from someone'), body: conversation?.isGroup ? conversation.name || t('Group') : t('Direct message'), tag: `call-${channelId}`, url: `/dms/${channelId}`, icon: author.image, kind: 'ring-end' },
    })
    fastify.io.to(userRoom(id)).emit(SocketEvents.NOTIFICATION, {
      serverId: null, serverName: null, channelId,
      channelName: conversation?.isGroup ? conversation.name || t('Group') : author.name,
      messageId: call.messageId, parentId: null, dm: true, author, preview: t('Missed call'), mentionsYou: false, missedCall: true,
    })
  }
  void sendPush(fastify, pushes, { everyDevice: true, ttl: 24 * 60 * 60 })
}

/** Check the call again at this time (and once more after the grace, for a call nobody managed to join). */
function schedule(fastify: FastifyInstance, channelId: string, callId: string, at: number) {
  setTimeout(() => {
    readCall(fastify, channelId)
      .then((call) => (call?.id === callId ? claimedSweep(fastify, channelId, { due: true }) : undefined))
      .catch((err) => fastify.log.error({ err }, 'checking a call’s ring failed'))
  }, Math.max(0, at - Date.now()) + 50).unref()
}

/**
 * One node at a time looks over a call, whichever started it: a claim, given back when done (or gone by itself after
 * five seconds). A look that was due (a ring's end) and finds it held tries again a moment later, so it never waits
 * for the next round of the periodic look.
 */
async function claimedSweep(fastify: FastifyInstance, channelId: string, opts: SweepOptions & { due?: boolean } = {}, tries = 0) {
  const claim = `dmcall:${channelId}:sweep`
  const mine = randomUUID()
  if (!(await fastify.redis.set(claim, mine, 'PX', 5000, 'NX'))) {
    if (opts.due && tries < 20) setTimeout(() => { void claimedSweep(fastify, channelId, opts, tries + 1).catch(() => {}) }, 250).unref()
    return
  }
  try {
    await sweep(fastify, channelId, opts)
  } finally {
    await fastify.redis.eval(`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`, 1, claim, mine)
  }
}

/**
 * Start a call in a conversation (0.9.18): the call's line ("Mara started a call"), the ring for everyone in it who
 * takes calls from the caller, the 20 seconds. The caller checks who may call. False when a call was there already
 * (then this is joining it).
 */
export async function startCall(fastify: FastifyInstance, channelId: string, callerId: string, video: boolean): Promise<boolean> {
  const [conversation] = await fastify.db.select({ isGroup: channels.isGroup }).from(channels).where(eq(channels.id, channelId)).limit(1)
  const startedAt = new Date()
  const call: StoredCall = {
    id: randomUUID(), startedBy: callerId, startedAt: startedAt.toISOString(), video, messageId: randomUUID(), group: !!conversation?.isGroup,
    ringUntil: startedAt.getTime() + ringMs(),
  }
  // One call at a time in a conversation: whoever made it first started it
  if (!(await fastify.redis.set(callKey(channelId), JSON.stringify(call), 'EX', KEEP_S, 'NX'))) return false
  schedule(fastify, channelId, call.id, call.ringUntil)
  schedule(fastify, channelId, call.id, call.ringUntil + EMPTY_GRACE_MS)
  await fastify.redis.multi().del(...NAMES.map((n) => setKey(channelId, n)), endKey(channelId))
    .sadd(setKey(channelId, 'answered'), callerId).expire(setKey(channelId, 'answered'), KEEP_S).sadd(OPEN, channelId).exec()

  // The line in the conversation, which reopens it for whoever closed it, as a message does. If it can't be written,
  // the call isn't left behind
  const line: CallLine = { video, startedAt: call.startedAt, endedAt: null, rung: [], joined: [] }
  const event: GroupEvent = { kind: 'call', call: line }
  let message
  try {
    ;[message] = await fastify.db.insert(messages).values({ id: call.messageId, channelId, authorId: callerId, content: '', event, createdAt: startedAt })
      .returning({ id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content, event: messages.event, parentId: messages.parentId, editedAt: messages.editedAt, createdAt: messages.createdAt })
  } catch (err) {
    await fastify.redis.multi().del(...forget(channelId)).srem(OPEN, channelId).exec()
    throw err
  }
  await reopenConversation(fastify.db, channelId)
  const people = await conversationPeople(fastify, channelId)
  const caller = people.find((p) => p.id === callerId)
  fastify.io.to(`channel:${channelId}`).emit(SocketEvents.MESSAGE_NEW, { ...message, author: { id: callerId, name: caller?.name ?? 'Someone', image: caller?.image ?? null }, mentions: [], attachments: [], reactions: [] })

  // Everyone it may ring: in the conversation, not a bot, taking calls from the caller
  // (not anyone who has already asked to join: two people calling each other at once)
  const rung: string[] = []
  for (const p of people) if (p.id !== callerId && !p.bot && !(await ringRefusal(fastify, callerId, p.id))) rung.push(p.id)
  const alreadyIn = new Set(await fastify.redis.smembers(setKey(channelId, 'answered')))
  const ringNow = rung.filter((id) => !alreadyIn.has(id))
  if (ringNow.length) {
    const ringing = ringNow.flatMap((id) => [call.ringUntil, id] as [number, string])
    await fastify.redis.multi().sadd(setKey(channelId, 'rung'), ...ringNow).zadd(setKey(channelId, 'ringing'), ...ringing).exec()
    await ring(fastify, channelId, call, callerId, ringNow, call.ringUntil)
  }
  await keep(fastify, channelId)
  await announce(fastify, channelId, { call: await shown(fastify, channelId, call) })
  dmsChanged(fastify, people.map((p) => p.id))
  return true
}

/**
 * Someone asked to be in the call (answering it, or Join): it stops ringing for them on every device, with a note
 * where it was ringing ("Answered on your phone").
 */
/**
 * A push notification's Answer: its one-time token, used up here; true when it was this person's, for the call
 * running there now (one made for an earlier call there does nothing). Someone else trying it leaves it be.
 */
export async function useAnswerToken(fastify: FastifyInstance, channelId: string, userId: string, token: string) {
  const call = await readCall(fastify, channelId)
  if (!call) return false
  const used = await fastify.redis.eval(`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`, 1, answerKey(channelId, token), `${userId}:${call.id}`)
  return used === 1
}

export async function answered(fastify: FastifyInstance, channelId: string, userId: string, device?: CallDevice) {
  const call = await readCall(fastify, channelId)
  if (!call) return
  await fastify.redis.sadd(setKey(channelId, 'answered'), userId)
  const was = (await fastify.redis.zrem(setKey(channelId, 'ringing'), userId)) === 1
  if (was) await ringEnded(fastify, channelId, [userId], 'answered', device)
  // A DM stops saying "Calling…" once it's answered
  if (was || !call.group) await announceNow(fastify, channelId)
}

/** Decline, on any of your devices: it stops ringing on all of them. In a DM the caller isn't told. False if it wasn't ringing you. */
export async function decline(fastify: FastifyInstance, channelId: string, userId: string) {
  const call = await readCall(fastify, channelId)
  if (!call || (await fastify.redis.zrem(setKey(channelId, 'ringing'), userId)) !== 1) return false
  await fastify.redis.multi().sadd(setKey(channelId, 'declined'), userId).expire(setKey(channelId, 'declined'), KEEP_S).set(coolKey(channelId, userId), '1', 'EX', 120).exec()
  await ringEnded(fastify, channelId, [userId], 'declined')
  if (call.group) await announceNow(fastify, channelId)
  return true
}

/**
 * The caller hangs up before anyone answered, from outside the call (their app couldn't get into it: a blocked
 * microphone). In the call, leaving it does the same. False when it isn't theirs to cancel.
 */
export async function cancelCall(fastify: FastifyInstance, channelId: string, userId: string) {
  const call = await readCall(fastify, channelId)
  if (!call || call.startedBy !== userId || (await answeredBy(fastify, channelId, call)).length) return false
  await endCall(fastify, channelId, 'ended')
  return true
}

/**
 * Someone left the call from their app (Leave, or the call they were in ended for them), connected or not: they no
 * longer count as on their way into it. LiveKit's leave says the rest for whoever reached its room. A call nobody is in
 * and nobody is on the way into is over at once: before, a call everyone answered and left before connecting (Join,
 * then Leave a moment on) waited out its ring and grace, and a Start in that time joined it without ringing anyone.
 */
export async function leftCall(fastify: FastifyInstance, channelId: string, userId: string) {
  const call = await readCall(fastify, channelId)
  if (!call) return
  await fastify.redis.srem(setKey(channelId, 'answered'), userId)
  // Still in its room as this server knows it: LiveKit's leave comes, and voiceLeft ends the call if it was the last
  if ((await currentChannelOf(fastify, userId)) === channelId) return
  // Everyone's connection went at once: the call waits for them (the sweep ends it if nobody comes back)
  if (await fastify.redis.exists(setKey(channelId, 'dropped'))) return
  if ((await participantsIn(fastify, channelId, null)).length) return
  if (await fastify.redis.scard(setKey(channelId, 'answered'))) return
  // A group's call still ringing someone runs on: they may yet answer
  if (call.group && (await fastify.redis.zcard(setKey(channelId, 'ringing')))) return
  await endCall(fastify, channelId, 'ended')
}

/**
 * Ring someone in the group again, from the call (its Ring button): only someone in the group who isn't in the call
 * and takes calls from whoever rings. Ringing someone who doesn't is nothing, said the same way.
 */
export async function ringAgain(fastify: FastifyInstance, channelId: string, byId: string, userId: string): Promise<'ok' | 'no-call' | 'not-in-call' | 'not-here' | 'cooling' | 'too-many'> {
  const call = await readCall(fastify, channelId)
  if (!call) return 'no-call'
  if ((await currentChannelOf(fastify, byId)) !== channelId) return 'not-in-call'
  const person = (await conversationPeople(fastify, channelId)).find((p) => p.id === userId)
  if (!person || person.bot || userId === byId) return 'not-here'
  if ((await currentChannelOf(fastify, userId)) === channelId || (await fastify.redis.zscore(setKey(channelId, 'ringing'), userId))) return 'ok'
  // Not a way to harass someone: none for two minutes after they declined, and three in ten minutes
  if (await fastify.redis.exists(coolKey(channelId, userId))) return 'cooling'
  if (!(await withinLimit(fastify, `dmcall-ring:${channelId}:${userId}`, 3, 600))) return 'too-many'
  if (await ringRefusal(fastify, byId, userId)) return 'ok'
  const until = Date.now() + ringMs()
  await fastify.redis.multi().sadd(setKey(channelId, 'rung'), userId).zadd(setKey(channelId, 'ringing'), until, userId).srem(setKey(channelId, 'declined'), userId)
    .hset(setKey(channelId, 'ringer'), userId, byId).exec()
  await keep(fastify, channelId)
  await ring(fastify, channelId, call, byId, [userId], until)
  schedule(fastify, channelId, call.id, until)
  await announceNow(fastify, channelId)
  return 'ok'
}

interface SweepOptions {
  // After a restart, once LiveKit's rooms are known again: a call whose room is empty is over
  restarted?: boolean
}

/**
 * The ring's time ran out for someone (a missed call for them, unless their answer is just arriving), or a DM's call
 * rang out with nobody answering (a missed call, the caller taken out of it). A call nobody managed to get into ends
 * after the grace; a DM's call left with one person in it ends after three minutes alone.
 */
async function sweep(fastify: FastifyInstance, channelId: string, opts: SweepOptions = {}) {
  const call = await readCall(fastify, channelId)
  if (!call) { await fastify.redis.srem(OPEN, channelId); return }
  await keep(fastify, channelId)
  const now = Date.now()
  const room = (await participantsIn(fastify, channelId, null)).length
  // Everyone's connection went at once (LiveKit's network, LiveKit restarting): the call waits for them as a DM's
  // call waits for one person alone, long enough for the app's own tries to bring them back
  const dropped = await fastify.redis.get(setKey(channelId, 'dropped'))
  const waiting = !!dropped && now < Number(dropped) + aloneMs()
  if (opts.restarted && room === 0 && !waiting && now - new Date(call.startedAt).getTime() > 10_000) return endCall(fastify, channelId, 'ended')
  const expired = await fastify.redis.zrangebyscore(setKey(channelId, 'ringing'), 0, now)
  const missedNow: string[] = []
  for (const id of expired) {
    if ((await fastify.redis.zrem(setKey(channelId, 'ringing'), id)) !== 1) continue
    // Answered as the ring ran out: not a missed call
    if (!(await fastify.redis.sismember(setKey(channelId, 'answered'), id))) missedNow.push(id)
  }
  if (missedNow.length) {
    await ringEnded(fastify, channelId, missedNow, 'missed')
    await missed(fastify, channelId, call, missedNow)
  }
  const others = await answeredBy(fastify, channelId, call)
  const stillRinging = await fastify.redis.zcard(setKey(channelId, 'ringing'))
  if (!call.group && !others.length && now >= call.ringUntil && !stillRinging) return endCall(fastify, channelId, 'unanswered')
  if (now >= call.ringUntil + EMPTY_GRACE_MS && room === 0 && !waiting) return endCall(fastify, channelId, 'ended')
  // Nobody came back for it
  if (dropped && !waiting && room === 0) return endCall(fastify, channelId, 'ended')
  const alone = call.group ? null : await fastify.redis.get(setKey(channelId, 'alone'))
  if (alone && now >= Number(alone) + aloneMs() && room <= 1) return endCall(fastify, channelId, 'ended')
  // A DM stops saying "Calling…" when its ring runs out: told once, not at every look
  const rangOut = !call.group && now >= call.ringUntil && !!(await fastify.redis.set(setKey(channelId, 'rangout'), '1', 'EX', KEEP_S, 'NX'))
  if (missedNow.length || rangOut) await announceNow(fastify, channelId)
}

/**
 * The call ended: its room emptied ('ended'), it rang out with nobody answering ('unanswered'), or it was ended for
 * everyone ('forced': a block between the two people in a DM, the conversation going). Its line becomes "Call · 12
 * min" or a missed call; anyone still being rung stops (a missed call for them, not when forced); anyone still in its
 * room is taken out.
 */
export async function endCall(fastify: FastifyInstance, channelId: string, how: 'ended' | 'unanswered' | 'forced', reason?: CallLine['reason']) {
  const call = await readCall(fastify, channelId)
  if (!call || !(await fastify.redis.set(endKey(channelId), call.id, 'EX', 30, 'NX'))) return
  const [ringing, rung, others, dropped] = await Promise.all([
    fastify.redis.zrange(setKey(channelId, 'ringing'), 0, -1), fastify.redis.smembers(setKey(channelId, 'rung')), answeredBy(fastify, channelId, call),
    fastify.redis.get(setKey(channelId, 'dropped')),
  ])
  // A call that waited for its people after they all dropped, and nobody came back: it lasted until the last one went,
  // not through the wait
  const endedAt = dropped && (await participantsIn(fastify, channelId, null)).length === 0 ? new Date(Number(dropped)) : new Date()
  // Gone first, so the room emptying below (each one out tells this file) finds no call to end again
  await fastify.redis.multi().del(...forget(channelId)).srem(OPEN, channelId).exec()

  const line: CallLine = { video: call.video, startedAt: call.startedAt, endedAt: endedAt.toISOString(), rung, joined: others, ...(reason && { reason }) }
  const event: GroupEvent = { kind: 'call', call: line }
  await fastify.db.update(messages).set({ event }).where(eq(messages.id, call.messageId))
  fastify.io.to(`channel:${channelId}`).emit(SocketEvents.MESSAGE_EDITED, { id: call.messageId, channelId, parentId: null, content: '', editedAt: null, event })

  if (ringing.length) {
    await ringEnded(fastify, channelId, ringing, how === 'unanswered' ? 'missed' : others.length ? 'ended' : 'cancelled')
    if (how !== 'forced') await missed(fastify, channelId, call, ringing)
  }
  for (const p of await participantsIn(fastify, channelId, null)) {
    await roomService()?.removeParticipant(channelId, p.userId).catch(() => {})
    await voiceLeft(fastify, { channelId, userId: p.userId })
  }
  await announce(fastify, channelId, { call: null, ...(how === 'unanswered' && { unanswered: true }) })
  dmsChanged(fastify, await participantIds(fastify.db, channelId))
}

/** Someone's in a DM or a group's call now, or not: their friends are told, never with whom. Not while Invisible. */
async function tellFriends(fastify: FastifyInstance, userId: string, inCall: boolean) {
  const [me] = await fastify.db.select({ status: user.presenceStatus }).from(user).where(eq(user.id, userId)).limit(1)
  if (me?.status === 'invisible') return
  const rows = await fastify.db.select({ id: friends.friendId }).from(friends).where(eq(friends.userId, userId))
  if (rows.length) fastify.io.to(rows.map((r) => userRoom(r.id))).emit(SocketEvents.FRIEND_CALL, { userId, inCall } satisfies FriendCall)
}

/** Of these people, the ones in a call in a DM or a group now (shown to their friends as "In a call"), not the Invisible. */
export async function inConversationCalls(fastify: FastifyInstance, userIds: string[]) {
  if (!userIds.length) return new Set<string>()
  const where = await fastify.redis.mget(...userIds.map((id) => `voice:user:${id}`))
  const byChannel = new Map<string, string[]>()
  userIds.forEach((id, i) => { const c = where[i]; if (c) byChannel.set(c, [...(byChannel.get(c) ?? []), id]) })
  if (!byChannel.size) return new Set<string>()
  const dms = await fastify.db.select({ id: channels.id }).from(channels).where(and(inArray(channels.id, [...byChannel.keys()]), isNull(channels.serverId)))
  const ids = dms.flatMap((c) => byChannel.get(c.id) ?? [])
  if (!ids.length) return new Set<string>()
  const visible = await fastify.db.select({ id: user.id }).from(user).where(and(inArray(user.id, ids), ne(user.presenceStatus, 'invisible')))
  return new Set(visible.map((u) => u.id))
}

/** A block between the two people in a DM ends the call there (a group's carries on). */
export async function blockEndsCall(fastify: FastifyInstance, a: string, b: string) {
  const key = [a, b].sort().join(':')
  const [dm] = await fastify.db.select({ id: channels.id }).from(channels).where(eq(channels.dmKey, key)).limit(1)
  if (dm && (await readCall(fastify, dm.id))) await endCall(fastify, dm.id, 'forced')
}

/**
 * Someone left a group (or was removed): out of its call and its ringing. A group that went with them takes its
 * call along.
 */
export async function leftConversation(fastify: FastifyInstance, channelId: string, userId: string, gone = false) {
  if (gone) return endCall(fastify, channelId, 'forced')
  if (!(await readCall(fastify, channelId))) return
  if ((await fastify.redis.zrem(setKey(channelId, 'ringing'), userId)) === 1) await ringEnded(fastify, channelId, [userId], 'ended')
  if ((await currentChannelOf(fastify, userId)) === channelId) {
    await roomService()?.removeParticipant(channelId, userId).catch(() => {})
    await voiceLeft(fastify, { channelId, userId })
  }
  await announceNow(fastify, channelId)
}

/**
 * After a restart (once lib/voice.ts has read LiveKit's rooms again, `restarted`): a call whose room is empty is over,
 * rings whose time ran out meanwhile are settled, and the rest are timed again.
 */
export async function resumeCalls(fastify: FastifyInstance, opts: SweepOptions = {}) {
  for (const channelId of await fastify.redis.smembers(OPEN)) {
    const call = await readCall(fastify, channelId)
    if (!call) { await fastify.redis.srem(OPEN, channelId); continue }
    await claimedSweep(fastify, channelId, opts)
    if (!(await readCall(fastify, channelId))) continue
    const ringing = await fastify.redis.zrange(setKey(channelId, 'ringing'), 0, -1, 'WITHSCORES')
    for (let i = 1; i < ringing.length; i += 2) schedule(fastify, channelId, call.id, Number(ringing[i]))
    schedule(fastify, channelId, call.id, call.ringUntil)
    schedule(fastify, channelId, call.id, call.ringUntil + EMPTY_GRACE_MS)
  }
}

/** Every node looks over the calls in conversations every few seconds (one at a time per call, by its claim). */
let sweeping: Sweep | null = null
export function startCallSweeps(fastify: FastifyInstance) {
  // Once per process: a second start (a plugin registered twice) adds no second round. Never two rounds at once either
  // (lib/sweeps.ts)
  if (sweeping) return sweeping
  sweeping = every(fastify.log, 'looking over the calls in conversations', (config.DM_CALL_SWEEP_SECONDS ?? 10) * 1000, async () => {
    for (const channelId of await fastify.redis.smembers(OPEN)) await claimedSweep(fastify, channelId)
  }, { level: 'error' })
  return sweeping
}

/** Turning encryption on (or asking to) ends a call there, its line saying why (encrypted calls come next). */
export async function encryptionEndsCall(fastify: FastifyInstance, channelId: string, next: 'off' | 'waiting' | 'on') {
  const call = await readCall(fastify, channelId)
  // Turning encryption on (or asking to) ends a call in the clear; turning it off ends an encrypted one
  if (call && (next === 'off' ? !!call.encrypted : !call.encrypted)) await endCall(fastify, channelId, 'forced', next === 'off' ? 'unencrypted' : 'encrypted')
}

/**
 * A track declared as sent in the clear into an encrypted call: LiveKit's webhook carries the encryption the sending
 * app declared when it published, not what its frames really are (LiveKit can't tell). A declared clear track is an app
 * too old to encrypt, or a fault: its sender is taken out of the call at once. An app that declares encryption and
 * sends in the clear isn't caught here; the apps never do (the key is set before anything is published).
 */
export async function clearTrackIn(fastify: FastifyInstance, channelId: string, userId: string, encryption: number) {
  if (encryption !== 0) return
  const call = await readCall(fastify, channelId)
  if (!call?.encrypted) return
  fastify.log.warn({ channelId, userId }, 'a track sent unencrypted into an encrypted call: its sender is taken out of it')
  await roomService()?.removeParticipant(channelId, userId).catch(() => {})
  await voiceLeft(fastify, { channelId, userId })
}

/**
 * Whoever may be in a conversation's room (lib/voice.ts asks as LiveKit says someone joined): its people, not
 * deactivated, and in a DM nobody blocked either way. A token kept after leaving a group, or a block, gets nobody in.
 */
async function mayBeInCall(fastify: FastifyInstance, channelId: string, userId: string) {
  const [row] = await fastify.db.select({ group: channels.isGroup, deactivatedAt: user.deactivatedAt })
    .from(dmParticipants).innerJoin(channels, eq(channels.id, dmParticipants.channelId)).innerJoin(user, eq(user.id, dmParticipants.userId))
    .where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, userId))).limit(1)
  if (!row || row.deactivatedAt) return false
  return row.group || !(await dmBlocked(fastify.db, channelId, userId))
}

/**
 * The call's line counts as read for whoever is in the call (the caller wrote it), unless something else waits
 * unread before it: then where they've read to stays.
 */
async function lineRead(fastify: FastifyInstance, channelId: string, call: StoredCall, userId: string) {
  if (userId === call.startedBy) return
  const at = new Date(call.startedAt)
  const moved = await fastify.db.execute(sql`
    insert into channel_reads (user_id, channel_id, last_read_at)
    select ${userId}, ${channelId}::uuid, ${at}
    where not exists (
      select 1 from messages m where m.channel_id = ${channelId}::uuid and m.deleted_at is null and m.author_id is distinct from ${userId}
        and m.created_at < ${at}
        and m.created_at > coalesce((select r.last_read_at from channel_reads r where r.user_id = ${userId} and r.channel_id = ${channelId}::uuid), '-infinity'::timestamptz))
    on conflict (user_id, channel_id) do update set last_read_at = greatest(channel_reads.last_read_at, excluded.last_read_at)
    returning 1`)
  if (moved.rows.length) readsChanged(fastify, userId, { kind: 'read', serverId: null, channelIds: [channelId] })
}

// What LiveKit says about a call's room (lib/voice.ts): who may be in it, who has been, and the last one out ends it
setDmCallHooks({
  allowed: mayBeInCall,
  async joined(fastify, channelId, userId) {
    const call = await readCall(fastify, channelId)
    if (call) {
      await fastify.redis.multi().sadd(setKey(channelId, 'joined'), userId).expire(setKey(channelId, 'joined'), KEEP_S).del(setKey(channelId, 'dropped')).exec()
      await lineRead(fastify, channelId, call, userId)
      // Someone came back to a DM's call left with one person in it: it no longer ends
      const back = !call.group && (await participantsIn(fastify, channelId, null)).length >= 2 && (await fastify.redis.del(setKey(channelId, 'alone'))) === 1
      // In the room without having answered (another tab's token): it stops ringing for them all the same
      if ((await fastify.redis.zrem(setKey(channelId, 'ringing'), userId)) === 1) {
        await ringEnded(fastify, channelId, [userId], 'answered')
        await announceNow(fastify, channelId)
      } else if (back || (!call.group && userId !== call.startedBy)) await announceNow(fastify, channelId)
    }
    await tellFriends(fastify, userId, true)
  },
  async left(fastify, channelId, userId, empty, dropped) {
    // Unless they're in another call already (joining one leaves this)
    const now = await currentChannelOf(fastify, userId)
    if (!now || now === channelId) await tellFriends(fastify, userId, false)
    if (empty && dropped) {
      // The last one out didn't leave: their connection went (and likely everyone's with it). The call waits for them
      // to come back (the sweep ends it if nobody does)
      const call = await readCall(fastify, channelId)
      const since = Date.now()
      if (call && await fastify.redis.set(setKey(channelId, 'dropped'), String(since), 'EX', KEEP_S, 'NX')) schedule(fastify, channelId, call.id, since + aloneMs())
      return
    }
    // The last one out left: the call is over
    if (empty) return endCall(fastify, channelId, 'ended')
    // A DM's answered call with one person left: it waits three minutes for the other to come back (a dropped
    // connection rejoins well within that), and says so to whoever is there
    const call = await readCall(fastify, channelId)
    if (call && !call.group && (await answeredBy(fastify, channelId, call)).length && (await participantsIn(fastify, channelId, null)).length === 1) {
      const since = Date.now()
      if (await fastify.redis.set(setKey(channelId, 'alone'), String(since), 'EX', KEEP_S, 'NX')) schedule(fastify, channelId, call.id, since + aloneMs())
      await announceNow(fastify, channelId)
    }
  },
})
