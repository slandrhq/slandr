import type { FastifyInstance } from 'fastify'
import os from 'node:os'
import { readFileSync } from 'node:fs'
import { and, eq, inArray } from 'drizzle-orm'
import { TrackSource, TrackType, type ParticipantInfo } from 'livekit-server-sdk'
import { CALL_CHANNEL_PEOPLE_MAX, CALL_CHANNEL_PEOPLE_MIN, Permissions, SocketEvents, TALK_KEEP_SECONDS, type CallPeopleSize, type TalkingSize, type VoiceHeld, type VoiceTalkState, type VoiceWait, type VoiceWaitOver } from '@slandr/shared'
import { channels, serverMembers, servers, user } from '../db/index.js'
import { can, getChannelAccess, type ChannelAccess } from './access.js'
import { getInstanceSettings } from './instance.js'
import { keptMinimums } from './locks.js'
import { channelAudience } from './channelEvents.js'
import { userRoom } from '../socket/handlers/presence.js'
import { heldHere } from './evasion.js'
import { applyGrants, callRights, claimOf, currentChannelOf, grantsFor, heldBy, keepOutOfCall, modStateOf, roomService, takeDownTrack, videoOverCall } from './voice.js'
import { every } from './sweeps.js'
import { meterIn, meterLiveKit, meterWants, peopleIn, setMeterRooms, withoutMeter } from './meter.js'

/**
 * Voice that a raid can't flood (0.9.18, part seven).
 *
 * People talking at once: every voice channel has a number of places to talk, the instance's ceiling for one channel
 * (Instance admin → Voice and video, proposed from the machine by deploy/voice.sh size) or the channel's own lower
 * one (off, or 2 to 10). Talking is an unmuted microphone, as the call sees it: someone takes a place as they unmute
 * (their voice:state, or LiveKit saying their microphone went out unmuted) and gives it back as they mute, leave, drop,
 * unpublish or are muted by a moderator. While a channel has free places nothing changes for anyone. When the last is
 * taken, everyone else in it loses the microphone from LiveKit's grants (updateParticipant, as a screen share's place
 * works), so nobody can talk past the number whatever their page does; the next to unmute stays muted and may join the
 * line. A place that frees while someone waits is kept 15 seconds for the first in line, who unmutes themselves (the
 * server never opens a microphone); Pass, or the time running out, hands it to the next. Whoever is held out stays so
 * until they ask for a place (they unmute, or push to talk's key goes down) and get one: a place that frees never gives
 * the microphone back to everyone held out at once, which let a crowd of pages that publish the moment they may talk
 * past the number for a few seconds (the droplet run, 2026-10-21; slice 7b). For the same reason someone joining while
 * anyone is held out joins held out too, and asks like them. Moderators (Mute members, or the channel's moderators) are
 * never held and take no place. A stage keeps its own speakers and has none of this; nor has a call in a DM or a group.
 *
 * What the page says can't be trusted, so LiveKit is asked as well: a mute is checked against its view of the
 * microphone before the place goes; a microphone LiveKit says went out unmuted is counted against the places before
 * it's accepted (none free: muted in LiveKit at once, then held out); and every few seconds each call's unmuted
 * microphones are counted from its room listing (sweepTalk), so a page that unmuted without saying so takes a place, or
 * loses its microphone when there is none. A restart rebuilds the places from the same listing (rebuildTalk).
 *
 * The new-member wait reaches voice here too: someone in a server's wait (its minutes, or a confirmed email) joins to
 * listen, with no microphone, camera or screen in their grants (callRights), until it ends; then their permissions are
 * pushed to them in the call and they're told (endWait), and nothing opens their microphone but them.
 */

// Who holds a place: user id -> when they took it (ms), so the line of talkers reads first taken first
const talkKey = (channelId: string) => `voice:talk:${channelId}`
// Who LiveKit is told may not send a microphone (the channel at its number, or held out since and not yet asked). Outside
// voice:*, so a restart keeps it, as LiveKit keeps their grants (slice 7b; rebuildTalk also works it out from LiveKit):
// whoever left meanwhile is dropped at the next settling, a call that's over by the sweep
const heldOutKey = (channelId: string) => `voiceheld:${channelId}`
// Who in the call is never held (Mute members, or the channel's moderators), worked out as they join and as access changes
const freeKey = (channelId: string) => `voice:free:${channelId}`
// Who in the call is in the new-member wait: user id -> when it ends (ms), 'email', or 'held' (a moderator looks first, part four)
const waitingKey = (channelId: string) => `voice:waiting:${channelId}`
// The line: user id -> when they joined it (ms). Outside voice:*, so a restart keeps it (sweepTalk drops whoever left meanwhile)
const lineKey = (channelId: string) => `voiceline:${channelId}`
// A place kept for the first in line: { userId, until } (ms), gone by itself a little after
const keptKey = (channelId: string) => `voicekept:${channelId}`
// When LiveKit last carried each place-holder's microphone unmuted (ms): a place nobody talks in for 10 s goes back
const liveKey = (channelId: string) => `voice:talklive:${channelId}`
// The voice channel someone just asked to join (a token made for it), a moment: what they say about their microphone
// before LiveKit says they're in is held for that channel (slice 7b)
export const joiningKey = (userId: string) => `voicejoining:${userId}`
// What they said meanwhile ('1' unmuted, '0' muted), settled as LiveKit says they're in (talkJoined)
const saidKey = (channelId: string, userId: string) => `voice:said:${channelId}:${userId}`
/** A place held with nothing said for this long goes back (LiveKit's view of the microphone, from the sweep) */
export const TALK_IDLE_MS = 10_000
// What was last put into effect for each person in a call, and what it was worked out from in Redis: the sweep's cheap look
export const grantsKey = (channelId: string) => `voice:grants:${channelId}`
// A disguised audio track just taken down: the sweep leaves that person's grants alone a moment
export const disguisedHoldKey = (channelId: string, userId: string) => `voice:disguisedhold:${channelId}:${userId}`

/** What someone's grants are worked out from in Redis, as one string: a moderator's mute, the places held, held out. */
export async function grantInputs(fastify: FastifyInstance, serverId: string, channelId: string, userId: string) {
  return JSON.stringify([await modStateOf(fastify, serverId, userId), await heldBy(fastify, serverId, channelId, userId)])
}

interface Kept { userId: string; until: number }
const parseKept = (raw: string | null): Kept | null => {
  if (!raw) return null
  try { const k = JSON.parse(raw) as Kept; return typeof k.userId === 'string' && typeof k.until === 'number' ? k : null } catch { return null }
}

// ------------------------------------------------------------------ the instance's ceiling

let piModel: boolean | null = null
const onPi = () => {
  if (piModel === null) {
    try { piModel = /raspberry/i.test(readFileSync('/proc/device-tree/model', 'utf8')) } catch { piModel = false }
  }
  return piModel
}

/**
 * What one channel of everyone talking carried in the load tests on a machine like
 * this one, as deploy/sizing.sh sorts machines: a Raspberry Pi 5 and a small VPS (2 vCPUs, 4 GB) carried 30, the
 * 4-vCPU, 8 GB droplet 60; no 8-core machine was tested, so twice the 4-core number is a projection. The proposal
 * is half of it (decided 2026-10-19, to keep a single voice channel from claiming too many resources in an edge
 * case): 15 on 2 vCPUs, 30 on 4.
 */
/**
 * The cores this process may use, where a container caps them: cgroup v2's cpu.max (quota over period), or v1's
 * cpu.cfs_quota_us over cpu.cfs_period_us. Memory is the machine's: the packaged installs cap the API's own container
 * (768 MB in deploy's compose files) though LiveKit, which carries the calls, isn't, so a memory limit read here would
 * size every install as the smallest.
 */
const readLimit = (file: string) => { try { return readFileSync(file, 'utf8').trim() } catch { return '' } }
export function machineLimits() {
  let cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
  let [quota, period] = readLimit('/sys/fs/cgroup/cpu.max').split(/\s+/)
  if (!quota) [quota, period] = [readLimit('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'), readLimit('/sys/fs/cgroup/cpu/cpu.cfs_period_us')]
  if (quota && quota !== 'max' && Number(quota) > 0 && Number(period) > 0) cores = Math.min(cores, Math.max(1, Math.ceil(Number(quota) / Number(period))))
  return { cores, memMb: os.totalmem() / 1024 / 1024 }
}

export function talkingSize(): Omit<TalkingSize, 'sized'> {
  const { cores, memMb } = machineLimits()
  const pi = onPi()
  const large = !pi && cores >= 8 && memMb >= 15000
  const medium = !pi && cores >= 4 && memMb >= 7000
  const carried = large ? 120 : medium ? 60 : 30
  return { cores, memGb: Math.round(memMb / 1024), pi, carried, projected: large, proposed: Math.floor(carried / 2) }
}

/** The ceiling every voice channel stays under: the Admin's number, or the machine's proposal. */
export async function talkingCeiling(db: FastifyInstance['db']) {
  const s = await getInstanceSettings(db)
  return s.callTalking ?? talkingSize().proposed
}

/** What Instance admin → Voice and video says about the ceiling. */
export async function talkingSizeInfo(db: FastifyInstance['db']): Promise<TalkingSize> {
  const s = await getInstanceSettings(db)
  return { ...talkingSize(), sized: s.callTalkingSizedAt ? { at: s.callTalkingSizedAt.toISOString(), cores: s.callTalkingSizedCores } : null }
}

// ------------------------------------------------------------------ people in one call (slice 7b)

/**
 * A call's cost is its voices forwarded: LiveKit sends everyone talking to everyone else, so T talking to P people is
 * T × (P − 1) streams out. The load test's "one channel, everyone talking" row is that budget for a machine this size:
 * `carried` talking to `carried` − 1 each (30 × 29 = 870 on 2 vCPUs; the droplet run of 2026-10-21 carried 15 talking
 * to 59 others, 885, as cleanly, and failed at 15 to 149). The people that budget leaves room for with T places to
 * talk is budget ÷ T + 1, rounded to 5: 60 with 15 talking on 2 vCPUs, 120 with 30 on 4, 30 with everyone talking.
 */
export const forwardBudget = (carried: number) => carried * (carried - 1)
export const peopleFor = (budget: number, talking: number) =>
  Math.min(CALL_CHANNEL_PEOPLE_MAX, Math.max(CALL_CHANNEL_PEOPLE_MIN, Math.round((budget / Math.max(1, talking) + 1) / 5) * 5))

/** The ceiling on people in any one voice channel's call: the Admin's number, or the machine's proposal for the talking ceiling now. */
export async function channelPeopleCeiling(db: FastifyInstance['db']) {
  const s = await getInstanceSettings(db)
  return s.callChannelPeople ?? peopleFor(forwardBudget(talkingSize().carried), s.callTalking ?? talkingSize().proposed)
}

/**
 * The voices one call may send (slice 7b): the lower of what the machine carried (forwardBudget) and what the instance's
 * two numbers allow, talking × (people − 1). Below it, a call where everyone talks is still within it; a stage holds its
 * speakers to everyone else within it.
 */
export async function callBudget(db: FastifyInstance['db']) {
  const s = await getInstanceSettings(db)
  const size = talkingSize(), talking = s.callTalking ?? size.proposed
  const people = s.callChannelPeople ?? peopleFor(forwardBudget(size.carried), talking)
  return Math.min(forwardBudget(size.carried), talking * (people - 1))
}
/** Whether a call of this many is past it if everyone talked: then nobody without a place keeps a microphone grant. */
const crowded = (people: number, budget: number) => people * (people - 1) > budget

/** What Instance admin → Voice and video says about it: the budget, the proposal for the talking ceiling now, what the two numbers allow. */
export async function callPeopleSize(db: FastifyInstance['db']): Promise<CallPeopleSize> {
  const budget = forwardBudget(talkingSize().carried)
  const talking = await talkingCeiling(db)
  const people = await channelPeopleCeiling(db)
  return { budget, talking, proposed: peopleFor(budget, talking), budgetNow: talking * (people - 1) }
}

/**
 * The number that holds in a channel's call: the lower of its own and the instance's ceiling. Null where there is
 * none: a stage (its speakers are chosen), a call in a DM or a group, anything that isn't a voice channel.
 */
export async function talkLimitOf(fastify: FastifyInstance, channelId: string) {
  const [c] = await fastify.db.select({ type: channels.type, serverId: channels.serverId, own: channels.talkLimit }).from(channels).where(eq(channels.id, channelId)).limit(1)
  if (!c || c.type !== 'voice' || !c.serverId) return null
  const instance = await talkingCeiling(fastify.db)
  return { serverId: c.serverId, own: c.own, instance, limit: c.own ? Math.min(c.own, instance) : instance }
}

/** Who is never held: Mute members here, or a moderator of this channel. */
export const neverHeld = (access: ChannelAccess | null | undefined) => !!access && (access.moderator || can(access, Permissions.MUTE_MEMBERS))

// ------------------------------------------------------------------ the new-member wait

/**
 * Someone's new-member wait in a server (0.9.12's, which holds posting), or null: the server's minutes since they
 * joined, then a confirmed email where the server asks for one and the instance sends email. A bot has none; an
 * instance Admin looking in isn't a member and has none. The same rule as lib/safety's postingCheck.
 */
export async function waitOf(fastify: FastifyInstance, serverId: string, userId: string): Promise<VoiceWait | null> {
  const [row] = await fastify.db
    .select({ joinedAt: serverMembers.joinedAt, wait: servers.newMemberWaitMinutes, needsEmail: servers.newMemberNeedsEmail, emailVerified: user.emailVerified, isBot: user.isBot })
    .from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId)).innerJoin(user, eq(user.id, serverMembers.userId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  if (!row || row.isBot) return null
  // Someone who may belong to an account banned here (0.9.18, part four) listens until a moderator answers
  if (await heldHere(fastify.db, serverId, userId)) return { until: null, email: false, held: true }
  // (the longer of its own wait and what Safety settings kept on asks, 0.9.21)
  const wait = Math.max(row.wait, (await keptMinimums(fastify.db, serverId)).wait)
  const ends = row.joinedAt.getTime() + wait * 60_000
  if (wait > 0 && ends > Date.now()) return { until: new Date(ends).toISOString(), email: false }
  if (row.needsEmail && !row.emailVerified && (await getInstanceSettings(fastify.db)).emailEnabled) return { until: null, email: true }
  return null
}

// When each wait in a call ends, on this server node: the microphone is pushed to them then (the sweep catches any
// this node didn't time, after a restart or on another node)
const waitTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Someone in the wait joined a call: remembered, and timed to end. */
async function noteWait(fastify: FastifyInstance, serverId: string, channelId: string, userId: string, wait: VoiceWait) {
  await fastify.redis.hset(waitingKey(channelId), userId, wait.until ? String(new Date(wait.until).getTime()) : wait.held ? 'held' : 'email')
  if (!wait.until) return
  const key = `${channelId}:${userId}`
  clearTimeout(waitTimers.get(key))
  // A timer can't wait longer than about 24 days; a wait is a day at most
  waitTimers.set(key, setTimeout(() => {
    waitTimers.delete(key)
    void endWait(fastify, serverId, channelId, userId).catch((err) => fastify.log.error({ err }, 'ending a new-member wait in a call failed'))
  }, Math.max(0, new Date(wait.until).getTime() - Date.now()) + 250).unref())
}

/**
 * Someone's wait may be over (its time came, or they confirmed their email): if it is, their microphone, camera and
 * screen are allowed in the call (LiveKit's grants) and they're told. They stay muted: they unmute themselves.
 */
export async function endWait(fastify: FastifyInstance, serverId: string, channelId: string, userId: string) {
  if (!(await fastify.redis.hexists(waitingKey(channelId), userId))) return false
  if (await waitOf(fastify, serverId, userId)) return false
  await fastify.redis.hdel(waitingKey(channelId), userId)
  const access = await getChannelAccess(fastify.db, userId, channelId)
  await applyGrants(fastify, serverId, channelId, userId, await callRights(fastify, access, userId))
  const over: VoiceWaitOver = { channelId, serverId }
  fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_WAIT_OVER, over)
  await announceWaits(fastify, channelId)
  return true
}

/** Someone confirmed their email: a call of theirs waiting for it opens to them. */
export async function emailWaitOver(fastify: FastifyInstance, userId: string) {
  const channelId = await currentChannelOf(fastify, userId)
  if (!channelId) return
  const lim = await talkLimitOf(fastify, channelId)
  if (lim) await endWait(fastify, lim.serverId, channelId, userId)
}

/** Who in the call is in the wait, and until when (ms, or null for an email), for its moderators. */
async function waitingIn(fastify: FastifyInstance, channelId: string) {
  const all = await fastify.redis.hgetall(waitingKey(channelId))
  // No end time: the email it waits for, or a moderator (a held member, 0.9.18 part four), which nobody else is told
  return Object.fromEntries(Object.entries(all).map(([id, v]) => [id, v === 'email' || v === 'held' ? null : new Date(Number(v)).toISOString()]))
}

/**
 * The wait's clock mark shows only to the person themselves and to moderators (decided 2026-10-20): the moderators
 * in the call are told who waits; nobody else is.
 */
export async function announceWaits(fastify: FastifyInstance, channelId: string) {
  const mods = await fastify.redis.smembers(freeKey(channelId))
  if (!mods.length) return
  fastify.io.to(mods.map(userRoom)).emit(SocketEvents.VOICE_WAITS, { channelId, waiting: await waitingIn(fastify, channelId) })
}

/** The same for one moderator loading the server's calls (GET /api/servers/:serverId/voice). */
export async function waitsOf(fastify: FastifyInstance, channelIds: string[]) {
  const out: Record<string, Record<string, string | null>> = {}
  for (const id of channelIds) {
    const w = await waitingIn(fastify, id)
    if (Object.keys(w).length) out[id] = w
  }
  return out
}

// ------------------------------------------------------------------ places

// Takes a place (KEYS: places, kept, line; ARGV: user, limit, now ms): 0 taken (or held already), 1 none free.
// A place kept for someone is theirs alone; nobody else counts it as free.
const CLAIM = `if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 0 end
local raw = redis.call('GET', KEYS[2])
local keptFor = nil
if raw then
  local ok, k = pcall(cjson.decode, raw)
  if ok and k and tonumber(k['until']) and tonumber(k['until']) > tonumber(ARGV[3]) then keptFor = k.userId end
end
if keptFor == ARGV[1] then
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
  redis.call('DEL', KEYS[2])
  redis.call('ZREM', KEYS[3], ARGV[1])
  return 0
end
local used = redis.call('ZCARD', KEYS[1])
if keptFor then used = used + 1 end
if used >= tonumber(ARGV[2]) then return 1 end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
return 0`

// Gives up a kept place when it is still the given person's (KEYS: kept, line; ARGV: user): 1 when it was
const GIVE_UP = `local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, k = pcall(cjson.decode, raw)
if not ok or not k or k.userId ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1`

const keptTimers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Someone unmuted, or LiveKit says their microphone went out: a place, if one is free. 'ok' (or they hold one, or are
 * never held, or the channel has no number), else 'held': the channel is at its number, they stay muted and LiveKit
 * keeps their microphone out.
 */
export async function claimTalk(fastify: FastifyInstance, channelId: string, userId: string, opts: { takeDown?: string } = {}): Promise<'ok' | 'held' | 'none'> {
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim || (await fastify.redis.sismember(freeKey(channelId), userId))) return 'ok'
  // Someone who can't talk here at all (no Speak, the new-member wait, a moderator's mute) takes no place: LiveKit gives them no microphone anyway
  if (await moderatorMuted(fastify, lim.serverId, userId)) return 'none'
  if (!(await callRights(fastify, await getChannelAccess(fastify.db, userId, channelId), userId)).speak) return 'none'
  const full = await fastify.redis.eval(CLAIM, 3, talkKey(channelId), keptKey(channelId), lineKey(channelId), userId, String(lim.limit), String(Date.now())) as number
  // A place taken now counts as talked in now: the sweep gives it back after 10 s of a microphone LiveKit carries muted
  if (!full) await fastify.redis.hset(liveKey(channelId), userId, String(Date.now()))
  // A microphone LiveKit already carries unmuted, with no place for it (slice 7b): muted in LiveKit before anything else,
  // so it's heard for the moment of a webhook at most; holding them out (the settling) then takes it down
  else if (opts.takeDown) await roomService()?.mutePublishedTrack(channelId, userId, opts.takeDown, true).catch(() => {})
  await settle(fastify, channelId)
  if (!full) return 'ok'
  const held: VoiceHeld = { channelId, limit: lim.limit, talking: await fastify.redis.zcard(talkKey(channelId)) }
  fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_HELD, held)
  return 'held'
}

/** Someone muted, left, dropped, unpublished or was muted by a moderator: their place goes to the line, or back to everyone. */
export async function releaseTalk(fastify: FastifyInstance, channelId: string, userId: string) {
  const had = (await fastify.redis.zrem(talkKey(channelId), userId)) === 1
  if (had) await settle(fastify, channelId)
  return had
}

/** Whether a microphone LiveKit carries for them is out and unmuted now (false when LiveKit doesn't know them). */
async function micLive(channelId: string, userId: string) {
  const service = roomService()
  if (!service) return false
  try {
    const p = await service.getParticipant(channelId, userId)
    return p.tracks.some((t) => t.source === TrackSource.MICROPHONE && !t.muted)
  } catch {
    return false
  }
}

/**
 * Someone's own mute or unmute (voice:state). Unmuting takes a place; muting gives it back once LiveKit agrees the
 * microphone is muted (a page that says it muted and goes on sending keeps its place, so it never talks past the
 * number). LiveKit hears of the mute a moment after the page says so: asked twice.
 */
export async function talkSelfState(fastify: FastifyInstance, userId: string, muted: boolean) {
  // Said on the way into a call, before LiveKit says they're in it (slice 7b): held for that channel, and settled as
  // they arrive (talkJoined), so an unmute there is answered (a place, or voice:held) rather than lost
  const joining = await fastify.redis.get(joiningKey(userId))
  if (joining && !(await currentChannelOf(fastify, userId)) && !(await fastify.redis.hexists(`voice:channel:${joining}`, userId))) {
    await fastify.redis.set(saidKey(joining, userId), muted ? '0' : '1', 'PX', 30_000)
    return
  }
  const channelId = await currentChannelOf(fastify, userId)
  if (!channelId || !(await fastify.redis.hexists(`voice:channel:${channelId}`, userId))) return
  if (!(await talkLimitOf(fastify, channelId))) return
  if (!muted) {
    await claimTalk(fastify, channelId, userId)
    return
  }
  // A mute gives the place back once LiveKit agrees: not waited for by whoever said it
  void releaseWhenMuted(fastify, channelId, userId).catch((err) => fastify.log.error({ err }, 'giving back a place to talk failed'))
}

async function releaseWhenMuted(fastify: FastifyInstance, channelId: string, userId: string) {
  if (!(await fastify.redis.zscore(talkKey(channelId), userId))) return
  if (await micLive(channelId, userId)) {
    await new Promise((r) => setTimeout(r, 1500))
    if (await micLive(channelId, userId)) return
  }
  // They may have unmuted again while LiveKit was asked: then the place stays theirs
  const self = await fastify.redis.hget('voice:self', userId)
  if (self && !(JSON.parse(self) as { muted?: boolean }).muted) return
  await releaseTalk(fastify, channelId, userId)
}

/**
 * LiveKit says someone's microphone was published or unpublished. One published unmuted, or by someone who says
 * they're unmuted, is counted against the places before it's accepted (slice 7b): a place, or none free and it's muted
 * in LiveKit at once and taken down. `track`: what LiveKit says of it (published muted: it takes no place yet).
 */
export async function talkTrack(fastify: FastifyInstance, channelId: string, userId: string, on: boolean, selfMuted: boolean, track?: { sid: string; muted?: boolean }) {
  if (!(await talkLimitOf(fastify, channelId))) return
  if (!on) await releaseTalk(fastify, channelId, userId)
  else if (!selfMuted || track?.muted === false) await claimTalk(fastify, channelId, userId, { takeDown: track?.muted === false ? track.sid : undefined })
}

/** A moderator's mute frees a place; their unmute takes one back if the person is unmuted themselves and one is free. */
export async function talkModerated(fastify: FastifyInstance, channelId: string, userId: string, change: { muted?: boolean; deafened?: boolean }, selfMuted: boolean) {
  if (!(await talkLimitOf(fastify, channelId))) return
  if (change.muted === true || change.deafened === true) await releaseTalk(fastify, channelId, userId)
  else if ((change.muted === false || change.deafened === false) && !selfMuted) await claimTalk(fastify, channelId, userId)
}

/**
 * Join the line, or leave it. 'not-in-call', 'free' (never held: just unmute), 'talking' (holding a place),
 * 'open' (a place is free: just unmute), else 'ok'.
 */
export async function setInLine(fastify: FastifyInstance, channelId: string, userId: string, inLine: boolean): Promise<'ok' | 'not-in-call' | 'free' | 'talking' | 'open'> {
  if (!(await fastify.redis.hexists(`voice:channel:${channelId}`, userId))) return 'not-in-call'
  if (!inLine) {
    await fastify.redis.zrem(lineKey(channelId), userId)
    if ((await fastify.redis.eval(GIVE_UP, 2, keptKey(channelId), lineKey(channelId), userId)) === 1) await holdOutAgain(fastify, channelId, userId)
    await settle(fastify, channelId)
    return 'ok'
  }
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim) return 'open'
  if (await fastify.redis.sismember(freeKey(channelId), userId)) return 'free'
  if (await fastify.redis.zscore(talkKey(channelId), userId)) return 'talking'
  const [used, kept] = await Promise.all([fastify.redis.zcard(talkKey(channelId)), fastify.redis.get(keptKey(channelId)).then(parseKept)])
  if (used + (kept ? 1 : 0) < lim.limit && !(await fastify.redis.zcard(lineKey(channelId)))) return 'open'
  await fastify.redis.zadd(lineKey(channelId), 'NX', Date.now(), userId)
  await settle(fastify, channelId)
  return 'ok'
}

/**
 * A place kept for someone went without their taking it (Pass, the time running out, out of the line): they're held
 * out again, as they were while they waited, and ask like anyone else held out (slice 7b). Their microphone, given
 * back with the kept place, goes with it.
 */
async function holdOutAgain(fastify: FastifyInstance, channelId: string, userId: string) {
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim || !(await fastify.redis.hexists(`voice:channel:${channelId}`, userId))) return
  if ((await fastify.redis.sismember(freeKey(channelId), userId)) || (await fastify.redis.zscore(talkKey(channelId), userId))) return
  if ((await fastify.redis.sadd(heldOutKey(channelId), userId)) !== 1) return
  await applyGrants(fastify, lim.serverId, channelId, userId, await callRights(fastify, await getChannelAccess(fastify.db, userId, channelId), userId))
}

/** Pass on the place kept for you: it goes to the next in line, and you're out of the line. */
export async function passTalk(fastify: FastifyInstance, channelId: string, userId: string) {
  const gave = (await fastify.redis.eval(GIVE_UP, 2, keptKey(channelId), lineKey(channelId), userId)) === 1
  if (!gave) await fastify.redis.zrem(lineKey(channelId), userId)
  else await holdOutAgain(fastify, channelId, userId)
  await settle(fastify, channelId)
  return gave
}

/** A moderator takes someone out of the line (and a place kept for them goes on). */
export async function takeOutOfLine(fastify: FastifyInstance, channelId: string, userId: string) {
  const was = (await fastify.redis.zrem(lineKey(channelId), userId)) === 1
  const gave = (await fastify.redis.eval(GIVE_UP, 2, keptKey(channelId), lineKey(channelId), userId)) === 1
  if (gave) await holdOutAgain(fastify, channelId, userId)
  if (was || gave) await settle(fastify, channelId)
  return was || gave
}

/** The kept place's time ran out: the next in line. */
async function keptRanOut(fastify: FastifyInstance, channelId: string, userId: string) {
  const raw = await fastify.redis.get(keptKey(channelId))
  const kept = parseKept(raw)
  if (!kept || kept.userId !== userId || kept.until > Date.now() + 100) return
  if ((await fastify.redis.eval(GIVE_UP, 2, keptKey(channelId), lineKey(channelId), userId)) === 1) {
    await holdOutAgain(fastify, channelId, userId)
    await settle(fastify, channelId)
  }
}

/** A channel's places and line, as everyone who can see it is told. */
export async function talkStateOf(fastify: FastifyInstance, channelId: string, lim?: Awaited<ReturnType<typeof talkLimitOf>>): Promise<VoiceTalkState | null> {
  lim ??= await talkLimitOf(fastify, channelId)
  if (!lim) return null
  const [talking, free, line, kept] = await Promise.all([
    fastify.redis.zrange(talkKey(channelId), 0, -1),
    fastify.redis.smembers(freeKey(channelId)),
    fastify.redis.zrange(lineKey(channelId), 0, -1, 'WITHSCORES'),
    fastify.redis.get(keptKey(channelId)).then(parseKept),
  ])
  const queue: VoiceTalkState['line'] = []
  for (let i = 0; i < line.length; i += 2) queue.push({ userId: line[i], since: new Date(Number(line[i + 1])).toISOString() })
  return {
    channelId, limit: lim.limit, own: lim.own, instance: lim.instance, talking, free: free.sort(), line: queue,
    kept: kept && kept.until > Date.now() ? { userId: kept.userId, until: new Date(kept.until).toISOString() } : null,
  }
}

/** Each of these channels' places, for the ones with a call (GET /api/servers/:serverId/voice). */
export async function talkStatesOf(fastify: FastifyInstance, channelIds: string[]) {
  const out: Record<string, VoiceTalkState> = {}
  for (const id of channelIds) {
    const state = await talkStateOf(fastify, id)
    if (state) out[id] = state
  }
  return out
}

/**
 * Whether someone may have a microphone in the grants they join with: always where the channel has no number, for
 * whoever is never held, holds a place or has one kept for them; otherwise while a place is free and nobody in the call
 * is held out (slice 7b: they're waiting to ask, and someone arriving, or joining again, asks like them).
 */
export async function talkOpenAtJoin(fastify: FastifyInstance, channelId: string, userId: string, access: ChannelAccess | null) {
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim || neverHeld(access) || (await fastify.redis.zscore(talkKey(channelId), userId))) return true
  const [used, kept, held] = await Promise.all([fastify.redis.zcard(talkKey(channelId)), fastify.redis.get(keptKey(channelId)).then(parseKept), fastify.redis.smembers(heldOutKey(channelId))])
  if (kept?.userId === userId) return true
  // Held out themselves (joining again): still, until they ask; or someone else is, and they ask first
  if (held.length) return false
  // A call too big for everyone in it to talk within the budget: a microphone only with a place (slice 7b)
  const people = (await fastify.redis.hlen(`voice:channel:${channelId}`)) + ((await fastify.redis.hexists(`voice:channel:${channelId}`, userId)) ? 0 : 1)
  if (crowded(people, await callBudget(fastify.db))) return false
  return used + (kept ? 1 : 0) < lim.limit
}

/**
 * LiveKit says someone joined a voice channel's call, before any grants are put into effect (lib/voice voiceJoined):
 * someone who'd join held out (talkOpenAtJoin) is held out already, so not even the first grants carry a microphone.
 */
export async function talkArriving(fastify: FastifyInstance, channelId: string, userId: string) {
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim) return
  const access = await getChannelAccess(fastify.db, userId, channelId)
  if (!(await talkOpenAtJoin(fastify, channelId, userId, access))) await fastify.redis.sadd(heldOutKey(channelId), userId)
}

export const heldOut = async (fastify: FastifyInstance, channelId: string, userId: string) => (await fastify.redis.sismember(heldOutKey(channelId), userId)) === 1

// One settling running per channel on this node, and at most one more asked for while it runs: however many changes
// arrive meanwhile, they're settled together once it ends (each reads the state as the last left it)
interface Settling { again: boolean; done: Promise<void> }
const settling = new Map<string, Settling>()

/** Puts a channel's places into effect: see settleNow. Resolves once a settling that saw this call's change is done. */
export function settle(fastify: FastifyInstance, channelId: string): Promise<void> {
  const running = settling.get(channelId)
  if (running) { running.again = true; return running.done }
  const slot: Settling = { again: false, done: Promise.resolve() }
  settling.set(channelId, slot)
  slot.done = (async () => {
    try {
      do { slot.again = false; await settleNow(fastify, channelId) } while (slot.again)
    } finally {
      settling.delete(channelId)
    }
  })()
  return slot.done
}

/**
 * After any change to a channel's places: a free place goes to the first in line, kept 15 seconds; then, with every
 * place taken (or kept), everyone else in the call who could be held loses the microphone from LiveKit's grants. With
 * one free again, nobody held out has it back until they ask for a place and get one (claimTalk), or it's kept for
 * them (slice 7b). Only the people whose grants change are sent to LiveKit, those losing a microphone first. Then the
 * channel hears.
 */
async function settleNow(fastify: FastifyInstance, channelId: string) {
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim) return
  const r = fastify.redis
  const [inCall, talking, free, held, firstInLine, keptRaw] = await Promise.all([
    r.hkeys(`voice:channel:${channelId}`), r.zrange(talkKey(channelId), 0, -1), r.smembers(freeKey(channelId)), r.smembers(heldOutKey(channelId)),
    r.zrange(lineKey(channelId), 0, 0), r.get(keptKey(channelId)),
  ])
  const here = new Set(inCall)
  let kept = parseKept(keptRaw)
  // A kept place for someone gone, or run out: given up (its timer may be on another node, or lost to a restart)
  if (kept && (!here.has(kept.userId) || kept.until <= Date.now())) {
    await r.eval(GIVE_UP, 2, keptKey(channelId), lineKey(channelId), kept.userId)
    kept = null
  }
  // A place free and someone waiting: kept for the first in line
  if (!kept && talking.length < lim.limit && firstInLine[0]) {
    const first = firstInLine[0]
    if (!here.has(first)) {
      await r.zrem(lineKey(channelId), first)
      return settleNow(fastify, channelId)
    }
    kept = { userId: first, until: Date.now() + TALK_KEEP_SECONDS * 1000 }
    const set = await r.set(keptKey(channelId), JSON.stringify(kept), 'PX', TALK_KEEP_SECONDS * 1000 + 5000, 'NX')
    if (set) {
      const key = `${channelId}:${first}`
      clearTimeout(keptTimers.get(key))
      keptTimers.set(key, setTimeout(() => {
        keptTimers.delete(key)
        void keptRanOut(fastify, channelId, first).catch((err) => fastify.log.error({ err }, 'handing on a kept place failed'))
      }, TALK_KEEP_SECONDS * 1000 + 50).unref())
    } else {
      kept = parseKept(await r.get(keptKey(channelId)))
    }
  }
  const full = talking.length + (kept ? 1 : 0) >= lim.limit
  // A call too big for everyone in it to talk within the budget: whoever has no place holds no microphone grant either
  // and asks for one, so a crowd that unmutes without saying so (LiveKit sends no event for it) carries nothing. Below
  // it, a silent unmute stays within the budget until the sweep counts it (slice 7b)
  const big = crowded(inCall.length, await callBudget(fastify.db))
  // Held out stays held out while they could be held: a free place is for whoever asks for it (claimTalk), never
  // handed to everyone waiting at once. Only a place taken (or kept for them) lets someone out
  const freeSet = new Set(free), talkingSet = new Set(talking), heldSet = new Set(held)
  const holding: string[] = [], letting: string[] = []
  for (const userId of inCall) {
    const could = !freeSet.has(userId) && !talkingSet.has(userId) && kept?.userId !== userId
    const hold = could && (full || big || heldSet.has(userId))
    if (hold === heldSet.has(userId)) continue
    if (hold) { await r.sadd(heldOutKey(channelId), userId); holding.push(userId) } else { await r.srem(heldOutKey(channelId), userId); letting.push(userId) }
  }
  // Someone held out who left meanwhile
  const gone = held.filter((id) => !here.has(id))
  if (gone.length) await r.srem(heldOutKey(channelId), ...gone)
  // Microphones taken before any are given, so a place changing hands never has both at once
  for (const userId of [...holding, ...letting]) {
    const access = await getChannelAccess(fastify.db, userId, channelId)
    await applyGrants(fastify, lim.serverId, channelId, userId, await callRights(fastify, access, userId))
  }
  await announceTalk(fastify, channelId, lim)
}

/** Everyone who can see the channel hears its places and line. */
export async function announceTalk(fastify: FastifyInstance, channelId: string, lim?: Awaited<ReturnType<typeof talkLimitOf>>) {
  const state = await talkStateOf(fastify, channelId, lim)
  if (!state) return
  fastify.io.to(await channelAudience(fastify, { id: channelId, serverId: lim?.serverId ?? (await talkLimitOf(fastify, channelId))!.serverId }, { ageGated: true })).emit(SocketEvents.VOICE_TALK, state)
}

// ------------------------------------------------------------------ joining, leaving, access

/**
 * Someone joined a voice channel's call: whether they're never held, whether they're in the new-member wait (timed to
 * end), and the places put into effect (with every place taken, they join held out).
 */
export async function talkJoined(fastify: FastifyInstance, serverId: string, channelId: string, userId: string) {
  const lim = await talkLimitOf(fastify, channelId)
  if (!lim) return
  const access = await getChannelAccess(fastify.db, userId, channelId)
  // A moderator never keeps a place (one left from before they were one goes to whoever needs it)
  if (neverHeld(access)) await fastify.redis.multi().sadd(freeKey(channelId), userId).zrem(talkKey(channelId), userId).exec()
  else await fastify.redis.srem(freeKey(channelId), userId)
  const wait = await waitOf(fastify, serverId, userId)
  if (wait) await noteWait(fastify, serverId, channelId, userId, wait)
  else await fastify.redis.hdel(waitingKey(channelId), userId)
  await settle(fastify, channelId)
  // What they said about their microphone on the way in, before LiveKit said they're here (slice 7b): an unmute asks
  // for a place now, and is told voice:held if there's none
  const said = await fastify.redis.getdel(saidKey(channelId, userId))
  if ((await fastify.redis.get(joiningKey(userId))) === channelId) await fastify.redis.del(joiningKey(userId))
  if (said === '1' && !neverHeld(access)) await claimTalk(fastify, channelId, userId)
  await announceWaits(fastify, channelId)
  // A moderator joining is told who waits
  if (neverHeld(access)) fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_WAITS, { channelId, waiting: await waitingIn(fastify, channelId) })
}

/** Someone left (or dropped from) a call: out of its places, its line and whatever was kept for them. */
export async function talkLeft(fastify: FastifyInstance, channelId: string, userId: string) {
  const r = fastify.redis
  await r.multi().hdel(grantsKey(channelId), userId).zrem(talkKey(channelId), userId).srem(heldOutKey(channelId), userId).srem(freeKey(channelId), userId).hdel(waitingKey(channelId), userId).zrem(lineKey(channelId), userId).hdel(liveKey(channelId), userId).exec()
  await r.eval(GIVE_UP, 2, keptKey(channelId), lineKey(channelId), userId)
  clearTimeout(waitTimers.get(`${channelId}:${userId}`))
  waitTimers.delete(`${channelId}:${userId}`)
  const empty = (await r.hlen(`voice:channel:${channelId}`)) === 0
  if (empty) {
    await r.del(talkKey(channelId), heldOutKey(channelId), freeKey(channelId), waitingKey(channelId), lineKey(channelId), keptKey(channelId), liveKey(channelId), grantsKey(channelId))
    return
  }
  await settle(fastify, channelId)
  await announceWaits(fastify, channelId)
}

/** Access changed in a server (roles, a channel's moderators): who is never held is worked out again, and the places settled. */
export async function talkAccessChanged(fastify: FastifyInstance, channelId: string, userId: string, access: ChannelAccess) {
  if (!(await talkLimitOf(fastify, channelId))) return
  if (neverHeld(access)) {
    await fastify.redis.sadd(freeKey(channelId), userId)
    // Never held now: a place they held goes to whoever needs it
    await fastify.redis.zrem(talkKey(channelId), userId)
  } else if ((await fastify.redis.srem(freeKey(channelId), userId)) === 1) {
    // Held like anyone now: someone talking keeps a place if one is free (the channel's settling holds them out otherwise)
    const self = await fastify.redis.hget('voice:self', userId)
    if (self && !(JSON.parse(self) as { muted?: boolean }).muted) await claimTalk(fastify, channelId, userId)
    // Muted: at the number, they're held out like anyone without a place
    else await settle(fastify, channelId)
  }
}

/** A channel's number changed (its own, or the instance's ceiling): the places settled again. */
export async function talkLimitChanged(fastify: FastifyInstance, channelId: string) {
  if (await fastify.redis.hlen(`voice:channel:${channelId}`)) await settle(fastify, channelId)
}

/** The instance's ceiling changed: every call running now settles to it. */
export async function talkCeilingChanged(fastify: FastifyInstance) {
  let cursor = '0'
  do {
    const [next, keys] = await fastify.redis.scan(cursor, 'MATCH', 'voice:channel:*', 'COUNT', 200)
    for (const key of keys) await talkLimitChanged(fastify, key.slice('voice:channel:'.length))
    cursor = next
  } while (cursor !== '0')
}

/** A voice channel was deleted: its places and line go with it. */
export async function talkChannelGone(fastify: FastifyInstance, channelId: string) {
  await fastify.redis.del(talkKey(channelId), heldOutKey(channelId), freeKey(channelId), waitingKey(channelId), lineKey(channelId), keptKey(channelId), liveKey(channelId))
}

/**
 * A server's new-member wait changed (raised, lowered, removed, the email asked for or not): everyone in its calls is
 * looked at again. A wait that's over ends (their microphone arrives); a wait that holds now, or holds longer, is
 * noted and timed, and takes away the microphone, camera, screen and any place to talk they had.
 */
export async function waitsChanged(fastify: FastifyInstance, serverId: string) {
  const rooms = await fastify.db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, serverId), eq(channels.type, 'voice')))
  for (const { id: channelId } of rooms) {
    const inCall = await fastify.redis.hkeys(`voice:channel:${channelId}`)
    if (!inCall.length) continue
    for (const userId of inCall) {
      const wait = await waitOf(fastify, serverId, userId)
      const was = await fastify.redis.hget(waitingKey(channelId), userId)
      if (!wait) {
        if (was) await endWait(fastify, serverId, channelId, userId)
        continue
      }
      await noteWait(fastify, serverId, channelId, userId, wait)
      await fastify.redis.zrem(talkKey(channelId), userId)
      const access = await getChannelAccess(fastify.db, userId, channelId)
      await applyGrants(fastify, serverId, channelId, userId, await callRights(fastify, access, userId))
    }
    await settle(fastify, channelId)
    await announceWaits(fastify, channelId)
  }
}

// ------------------------------------------------------------------ LiveKit's view

const unmutedMics = (participants: { identity: string; tracks: { source: TrackSource; muted: boolean }[] }[]) =>
  new Set(participants.filter((p) => p.tracks.some((t) => t.source === TrackSource.MICROPHONE && !t.muted)).map((p) => p.identity))

/**
 * After a restart (lib/voice syncVoiceState rebuilt who is in each call from LiveKit's rooms): each voice channel's
 * places are whoever LiveKit carries an unmuted microphone for, first joined first, who isn't never held; who is in
 * the wait is worked out again; then each is settled, which holds out the rest when every place is taken. Someone
 * talking past the number when this server went down keeps talking until they stop.
 */
export async function rebuildTalk(fastify: FastifyInstance, found: { channelId: string; serverId: string | null; userId: string; entry: { joinedAt: string } }[]) {
  const service = roomService()
  const byChannel = new Map<string, typeof found>()
  for (const f of found) if (f.serverId) byChannel.set(f.channelId, [...(byChannel.get(f.channelId) ?? []), f])
  for (const [channelId, people] of byChannel) {
    const lim = await talkLimitOf(fastify, channelId)
    if (!lim) continue
    const listed = service ? withoutMeter(await service.listParticipants(channelId).catch(() => [])) : []
    const live = unmutedMics(listed)
    for (const p of [...people].sort((a, b) => a.entry.joinedAt.localeCompare(b.entry.joinedAt))) {
      const access = await getChannelAccess(fastify.db, p.userId, channelId)
      if (neverHeld(access)) await fastify.redis.sadd(freeKey(channelId), p.userId)
      else if (live.has(p.userId)) await fastify.redis.multi().zadd(talkKey(channelId), Date.now(), p.userId).hset(liveKey(channelId), p.userId, String(Date.now())).exec()
      else {
        // Held out when this server went down (slice 7b): LiveKit gives them no microphone though they could speak and no
        // moderator muted them. They stay held out, rather than the restart giving everyone held out their microphone back
        const permission = listed.find((x) => x.identity === p.userId)?.permission
        if (permission && !(permission.canPublishSources ?? []).includes(TrackSource.MICROPHONE) && !(await moderatorMuted(fastify, lim.serverId, p.userId))
          && (await callRights(fastify, access, p.userId)).speak) await fastify.redis.sadd(heldOutKey(channelId), p.userId)
      }
      const wait = await waitOf(fastify, lim.serverId, p.userId)
      if (wait) await noteWait(fastify, lim.serverId, channelId, p.userId, wait)
    }
    // The line kept over the restart: only those still in the call
    const inLine = await fastify.redis.zrange(lineKey(channelId), 0, -1)
    const left = inLine.filter((id) => !people.some((p) => p.userId === id))
    if (left.length) await fastify.redis.zrem(lineKey(channelId), ...left)
    await settle(fastify, channelId)
  }
}

/**
 * Every few seconds, for each call in a server: LiveKit's listing is read, and anyone whose grants there aren't what
 * they should be now (a token kept from before a mute, a raid's mute or a full channel; an update LiveKit didn't take)
 * gets them again. Then for each voice channel: a place kept past its time goes on, a wait whose time came ends;
 * someone whose microphone LiveKit carries unmuted without a place takes one, or (none free) is held out, which stops
 * it; a place whose microphone LiveKit hasn't carried unmuted for 10 seconds goes back (push to talk with the key up,
 * a page that muted without saying so). Lines whose calls emptied while this server was down go too.
 */
let sweeping = false
export async function sweepTalk(fastify: FastifyInstance) {
  // A long sweep doesn't overlap the next, on this node; one node at a time across them
  if (sweeping) return
  sweeping = true
  try { await sweepOnce(fastify) } finally { sweeping = false }
}

const sameSources = (a: readonly number[], b: readonly number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join()

/** Whoever LiveKit lists in a server's call with grants that aren't what they should be gets them again. Returns how many. */
export async function reconcileGrants(fastify: FastifyInstance, channelId: string, serverId: string, listed: { identity: string; permission?: { canPublishSources: number[]; canSubscribe: boolean; canPublish: boolean } }[]) {
  let fixed = 0
  for (const p of listed) {
    if (!p.permission || !(await fastify.redis.hexists(`voice:channel:${channelId}`, p.identity))) continue
    // A disguised track just taken down: its source is held off a moment on purpose (lib/voice disguisedAudio)
    if (await fastify.redis.exists(disguisedHoldKey(channelId, p.identity))) continue
    // The cheap look first: LiveKit has what was last put into effect, and nothing it was worked out from in Redis (a
    // moderator's mute, places held, held out) has changed since. Then the database isn't asked
    if (await grantsStillHold(fastify, serverId, channelId, p.identity, p.permission)) continue
    const access = await getChannelAccess(fastify.db, p.identity, channelId)
    const rights = await callRights(fastify, access, p.identity)
    const want = grantsFor(rights, await modStateOf(fastify, serverId, p.identity), await heldBy(fastify, serverId, channelId, p.identity))
    if (sameSources(p.permission.canPublishSources ?? [], want.canPublishSources) && p.permission.canSubscribe === want.canSubscribe && p.permission.canPublish === want.canPublish) continue
    await applyGrants(fastify, serverId, channelId, p.identity, rights)
    fixed++
  }
  return fixed
}

/** Whether what was last put into effect for someone still holds: LiveKit has it, and its Redis inputs are unchanged. */
async function grantsStillHold(fastify: FastifyInstance, serverId: string, channelId: string, userId: string, permission: { canPublishSources: number[]; canSubscribe: boolean; canPublish: boolean }) {
  const raw = await fastify.redis.hget(grantsKey(channelId), userId)
  if (!raw) return false
  const last = JSON.parse(raw) as { sources: number[]; sub: boolean; pub: boolean; inputs: string }
  if (!sameSources(permission.canPublishSources ?? [], last.sources) || permission.canSubscribe !== last.sub || permission.canPublish !== last.pub) return false
  return last.inputs === await grantInputs(fastify, serverId, channelId, userId)
}

// One log line per channel per minute at most, for a channel whose sweep fails
const sweepErrorsLogged = new Map<string, number>()

/**
 * Each video track LiveKit lists in a call, judged as its webhook was (0.10.0, K7): a claim changed after it was
 * published (LiveKit sends no webhook for that) or a webhook that never came is taken down within one sweep, in a
 * server's call or a DM's or a group's (W8 N3). Sound sent as a camera or a screen too. A call within its steps costs a
 * Redis read per person with video and no database. Returns how many tracks were taken down.
 */
export async function sweepVideo(fastify: FastifyInstance, channelId: string, serverId: string | null, listed: readonly Pick<ParticipantInfo, 'identity' | 'tracks'>[]) {
  let taken = 0
  for (const p of listed) {
    for (const t of p.tracks) {
      const disguised = t.type === TrackType.AUDIO && (t.source === TrackSource.CAMERA || t.source === TrackSource.SCREEN_SHARE)
      if (t.type !== TrackType.VIDEO && !disguised) continue
      const over = disguised ? null : await videoOverCall(fastify, channelId, p.identity, t, serverId)
      if (!disguised && !over) continue
      await takeDownTrack(fastify, channelId, p.identity, t.source, t.sid, over?.why ?? 'audio as video', over ? { claim: claimOf(t), step: over.step?.id ?? null } : undefined)
      taken++
    }
  }
  return taken
}

async function sweepOnce(fastify: FastifyInstance) {
  const r = fastify.redis
  if (!(await r.set('voicetalk:sweep', '1', 'PX', 4500, 'NX'))) return
  const ids: string[] = []
  let cursor = '0'
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', 'voice:channel:*', 'COUNT', 200)
    ids.push(...keys.map((k) => k.slice('voice:channel:'.length)))
    cursor = next
  } while (cursor !== '0')
  const service = roomService()
  // …and LiveKit's rooms with someone in them (0.10.0): a room whose people this server never recorded (a token kept
  // from before, its join turned away or its webhook lost) is looked at too
  // (and how many in each publish anything: a DM's call with nobody publishing has no video to look at)
  const publishers = new Map<string, number>()
  const people = new Map<string, number>()
  const metered = await meterIn(fastify)
  if (service) {
    const rooms = await service.listRooms().catch(() => [])
    for (const room of rooms) {
      publishers.set(room.name, room.numPublishers)
      people.set(room.name, peopleIn(room, metered))
      if (room.numParticipants > 0 && !ids.includes(room.name)) ids.push(room.name)
    }
  }
  const calls = ids.length ? await fastify.db.select({ id: channels.id, serverId: channels.serverId }).from(channels).where(inArray(channels.id, ids.filter((id) => /^[0-9a-f-]{36}$/.test(id)))) : []
  // The video meter's calls (0.10.0, K11): those with anything published, from this same listing; with any LiveKit but
  // Slandr's, only those with two people or more (k11d-lk, lib/meter.ts meterWants)
  const livekit = await meterLiveKit(fastify)
  await setMeterRooms(fastify, calls.filter((c) => meterWants(livekit, people.get(c.id) ?? 0, publishers.get(c.id) ?? 0)).map((c) => c.id)).catch(() => {})
  let fixed = 0, checked = 0, video = 0
  const started = Date.now()
  for (const call of calls) {
    // One channel's failure doesn't stop the others'
    try {
      // A DM's or a group's call (0.10.0, K7; W8 N3): its video, as LiveKit lists it, and nothing else
      if (!call.serverId) {
        if (!publishers.get(call.id)) continue
        const listed = service ? await service.listParticipants(call.id).then(withoutMeter, () => null) : null
        if (listed) video += await sweepVideo(fastify, call.id, null, listed)
        continue
      }
      const got = await sweepChannel(fastify, call.id, call.serverId, service)
      fixed += got.fixed; checked += got.checked; video += got.video
    } catch (err) {
      const at = sweepErrorsLogged.get(call.id) ?? 0
      if (Date.now() - at > 60_000) {
        sweepErrorsLogged.set(call.id, Date.now())
        fastify.log.warn({ err, channelId: call.id }, 'sweeping a call failed')
      }
    }
  }
  // How many people's grants LiveKit had wrong this sweep: 0 in a steady state. Counted in Redis too (all nodes, since
  // the server started counting), so it can be read without the server's log
  if (checked) await r.multi().incrby('voicestat:grant-checks', checked).incrby('voicestat:grant-fixes', fixed).exec()
  if (fixed) fastify.log.info({ fixed, checked, video }, 'grants put right against LiveKit')
  else fastify.log.debug({ fixed, checked, video, calls: calls.length, ms: Date.now() - started }, 'grants checked against LiveKit')
  // Lines of calls that are over
  cursor = '0'
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', 'voiceline:*', 'COUNT', 200)
    for (const key of keys) if (!(await r.exists(`voice:channel:${key.slice('voiceline:'.length)}`))) await r.del(key)
    cursor = next
  } while (cursor !== '0')
  // …and who was held out of them (kept outside voice:* over a restart)
  cursor = '0'
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', 'voiceheld:*', 'COUNT', 200)
    for (const key of keys) if (!(await r.exists(`voice:channel:${key.slice('voiceheld:'.length)}`))) await r.del(key)
    cursor = next
  } while (cursor !== '0')
}

// Someone LiveKit lists in a call that this server hasn't recorded is given this long for its join to be heard
const UNRECORDED_GRACE_MS = 15_000
// How often each person in a call is checked again for whether they may be in it, at most
const ACCESS_RECHECK_MS = 30_000

/**
 * Who LiveKit lists in a server's call and may not be in it (0.10.0, S14) is taken out (lib/voice keepOutOfCall):
 * someone this server never recorded there, after a moment for their join to arrive, and each recorded person again
 * every 30 seconds (a timeout, a lost Join voice, a channel gone private: whatever no event took them out for).
 * Returns who is left.
 */
async function keepOutListed<T extends { identity: string; joinedAt?: bigint; joinedAtMs?: bigint }>(fastify: FastifyInstance, channelId: string, serverId: string, listed: T[]) {
  const r = fastify.redis
  const now = Date.now()
  const left: T[] = []
  for (const p of listed) {
    let out = false
    if (!(await r.hexists(`voice:channel:${channelId}`, p.identity))) {
      const joinedAt = Number(p.joinedAtMs || (p.joinedAt ?? 0n) * 1000n)
      if (joinedAt && now - joinedAt >= UNRECORDED_GRACE_MS) out = await keepOutOfCall(fastify, serverId, channelId, p.identity, true)
    } else if (await r.set(`voiceaccess:${channelId}:${p.identity}`, '1', 'PX', ACCESS_RECHECK_MS, 'NX')) {
      out = await keepOutOfCall(fastify, serverId, channelId, p.identity, false)
    }
    if (!out) left.push(p)
  }
  return left
}

async function sweepChannel(fastify: FastifyInstance, channelId: string, serverId: string, service: ReturnType<typeof roomService>) {
  const r = fastify.redis
  const all = service ? await service.listParticipants(channelId).then(withoutMeter, () => null) : null
  const listed = all ? await keepOutListed(fastify, channelId, serverId, all) : null
  // Video past the call's limits first (0.10.0, K7): its source is then held off a moment, which reconcileGrants leaves be
  const video = listed ? await sweepVideo(fastify, channelId, serverId, listed) : 0
  const result = { fixed: listed ? await reconcileGrants(fastify, channelId, serverId, listed) : 0, checked: listed?.length ?? 0, video }
  {
    const lim = await talkLimitOf(fastify, channelId)
    if (!lim) return result
    const kept = parseKept(await r.get(keptKey(channelId)))
    if (kept && kept.until <= Date.now()) await keptRanOut(fastify, channelId, kept.userId)
    for (const [userId, v] of Object.entries(await r.hgetall(waitingKey(channelId)))) {
      if (v !== 'email' && v !== 'held' && Number(v) <= Date.now()) await endWait(fastify, lim.serverId, channelId, userId)
    }
    if (!listed) return result
    const live = unmutedMics(listed)
    const known = new Set(listed.map((p) => p.identity))
    const now = Date.now()
    const [talking, free] = await Promise.all([r.zrange(talkKey(channelId), 0, -1), r.smembers(freeKey(channelId))])
    for (const userId of live) {
      if (talking.includes(userId)) await r.hset(liveKey(channelId), userId, String(now))
      if (free.includes(userId) || talking.includes(userId) || !(await r.hexists(`voice:channel:${channelId}`, userId))) continue
      const mic = listed.find((p) => p.identity === userId)?.tracks.find((t) => t.source === TrackSource.MICROPHONE && !t.muted)
      await claimTalk(fastify, channelId, userId, { takeDown: mic?.sid })
    }
    // A place nobody has talked in for 10 s goes back. Only for someone LiveKit lists: a call it doesn't know of (a
    // moment after joining) isn't judged
    for (const userId of talking) {
      if (!known.has(userId) || live.has(userId)) continue
      const last = Number(await r.hget(liveKey(channelId), userId)) || 0
      if (!last) await r.hset(liveKey(channelId), userId, String(now))
      else if (now - last >= TALK_IDLE_MS) await releaseTalk(fastify, channelId, userId)
    }
  }
  return result
}

/** The sweep, every five seconds: never two at once (a LiveKit slow to answer held one for longer; lib/sweeps.ts) */
export function startTalkSweeps(fastify: FastifyInstance) {
  return every(fastify.log, 'sweeping the places to talk', 5000, () => sweepTalk(fastify))
}

/** Whether someone is muted by a moderator in a server (they never hold a place then). */
export const moderatorMuted = async (fastify: FastifyInstance, serverId: string, userId: string) => {
  const mod = await modStateOf(fastify, serverId, userId)
  return mod.muted || mod.deafened
}

/** The most people talking in any one channel of each server, for Instance admin's In use now. */
export async function mostTalkingByServer(fastify: FastifyInstance) {
  const r = fastify.redis
  const out = new Map<string, { used: number; limit: number; channelId: string; channelName: string }>()
  let cursor = '0'
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', 'voice:talk:*', 'COUNT', 200)
    for (const key of keys) {
      const channelId = key.slice('voice:talk:'.length)
      const [c] = await fastify.db.select({ serverId: channels.serverId, name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
      const lim = c?.serverId ? await talkLimitOf(fastify, channelId) : null
      if (!c?.serverId || !lim) continue
      const used = await r.zcard(key)
      const best = out.get(c.serverId)
      if (!best || used > best.used) out.set(c.serverId, { used, limit: lim.limit, channelId, channelName: c.name })
    }
    cursor = next
  } while (cursor !== '0')
  return out
}
