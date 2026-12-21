import type { FastifyInstance } from 'fastify'
import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import { RoomServiceClient, TrackSource, TrackType } from 'livekit-server-sdk'
import { Permissions, SocketEvents, cameraStep, type VoiceFull, screenStep, voiceStep, type CallLimits, type CallQuality, type VoiceCapacity, type VoiceModerated, type VoiceParticipant, type VoiceSelfState, type VoiceVideoLimit, type VoiceWait, type VoiceWatchers, SCREEN_NAME_MAX } from '@slandr/shared'
import { channels, user, voiceInvites } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { limits } from './entitlements.js'
import { config } from '../config.js'
import { channelAudience } from './channelEvents.js'
import { ageOpenSql, can, getChannelAccess, visibleChannelsInSql, type ChannelAccess, type ServerAccess } from './access.js'
import { skipsTimeouts, timedOutIn } from './safety.js'
import { joinedDuringLockdown } from './raids.js'
import { announceStage, endStage, isLive, isSpeaker, speakerCount, stageLeft } from './stage.js'
import { serverRoom, userRoom } from '../socket/handlers/presence.js'
import { callBudget, channelPeopleCeiling, disguisedHoldKey, grantInputs, grantsKey, heldOut, joiningKey, rebuildTalk, releaseTalk, settle, talkAccessChanged, talkArriving, talkChannelGone, talkJoined, talkLeft, talkModerated, talkSelfState, talkTrack, waitOf } from './talk.js'
import { raidMuteOnJoin, raidVoiceChanged } from './raidVoice.js'
import { tellTookPart } from './tell.js'
import { forgetMeterRoom, withoutMeter } from './meter.js'
import { STEP_KEPT_S, holdStep, judgeVideo, letGoStep, soundStepFor, stepFor, type VideoClaim, type VideoOver } from './videoLimits.js'

/**
 * Who is in which voice channel (0.2.0). LiveKit is the source of truth: its
 * webhooks say who joined and left, and at start the state is rebuilt from
 * its rooms. Kept in Redis so every server node sees the same.
 *
 * A voice channel's LiveKit room is named by the channel's id; a person's
 * identity in it is their user id. One call at a time: joining a second
 * channel drops you from the first.
 *
 * A call in a DM or a group (0.9.18, part two) is the same: its room is the
 * conversation's id, and it has no server. It counts in the instance's call
 * sizes only, and its camera and screen-share places are the instance's (a
 * share also takes one of the conversation's, as a channel's does). Ringing,
 * and the call's line in the conversation, are lib/dmCalls.ts's.
 */

// Hash per channel: userId -> { sid, joinedAt }
const channelKey = (channelId: string) => `voice:channel:${channelId}`
// Per person: the channel they're in
const userKey = (userId: string) => `voice:user:${userId}`
// userId -> their own mute and deafen. Kept apart from the channel entry:
// the client reports it as it connects, which can beat LiveKit's webhook.
const SELF_KEY = 'voice:self'
const NOT_MUTED: Readonly<VoiceSelfState> = Object.freeze({ muted: false, deafened: false })
// Per server, userId -> a moderator's mute, deafen, video off, screen share
// off and share's sound off (3.11, 3.45). Outside voice:* (rebuilt at start): they last,
// across calls, until a moderator undoes them.
const modKey = (serverId: string) => `voicemod:${serverId}`
export interface ModState { muted: boolean; deafened: boolean; videoOff: boolean; screenOff: boolean; screenSoundOff: boolean }
const NOT_MODERATED: Readonly<ModState> = Object.freeze({ muted: false, deafened: false, videoOff: false, screenOff: false, screenSoundOff: false })
// userId -> whether their camera and screen share are on (0.5.0), from
// LiveKit's track events
const MEDIA_KEY = 'voice:media'
interface Media { camera: boolean; screen: boolean }
// Frozen, like the other defaults here: they're shared, so changing one would
// change everyone's (0.5.1: a camera turned on made everyone "sharing").
const NO_MEDIA: Readonly<Media> = Object.freeze({ camera: false, screen: false })
// Per channel, who holds one of its screen-share places (the instance's
// screenSharesPerChannel). Holding one is what lets LiveKit take the share.
const screenKey = (channelId: string) => `voice:screen:${channelId}`
// userId -> what the person sharing said about their share when they took a place:
// what it's called (the application or window, as they chose to show it), and
// whether its sound carries the call back (Windows 10 can't keep it out)
const SCREEN_INFO_KEY = 'voice:screen-info'
export interface ScreenInfo { name: string; echo: boolean }
const parseScreenInfo = (raw: string | null | undefined): ScreenInfo => {
  if (!raw) return { name: '', echo: false }
  const i = JSON.parse(raw) as Partial<ScreenInfo>
  return { name: typeof i.name === 'string' ? i.name : '', echo: !!i.echo }
}
// Per channel, who is watching whose share: watcher's userId -> the sharer's.
// Watching is a choice, so the person sharing can be told who made it.
const watchKey = (channelId: string) => `voice:watching:${channelId}`
// Call capacity (0.9.0): sets of user ids (a person is in one call at a
// time), per server and across the instance: who is in a server's calls,
// who holds a camera place, who holds a screen-share place. A share needs a
// place in its channel, its server and the instance; a camera in its server
// and the instance. All under voice:*, so a restart rebuilds them.
const peopleKey = (serverId: string) => `voice:people:${serverId}`
const ALL_PEOPLE = 'voice:people:all'
const cameraKey = (serverId: string) => `voice:camera:${serverId}`
const ALL_CAMERAS = 'voice:camera:all'
const serverScreenKey = (serverId: string) => `voice:screen:server:${serverId}`
const ALL_SCREENS = 'voice:screen:all'

interface Entry { sid: string; joinedAt: string }

let rooms: RoomServiceClient | null = null
/** LiveKit's room API, or null when voice is off. */
export function roomService() {
  if (!config.VOICE) return null
  rooms ??= new RoomServiceClient(config.LIVEKIT_HOST, config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET)
  return rooms
}

function parseSelf(raw: string | null | undefined): VoiceSelfState {
  if (!raw) return NOT_MUTED
  const s = JSON.parse(raw) as VoiceSelfState
  return { muted: !!s.muted || !!s.deafened, deafened: !!s.deafened }
}
function parseMod(raw: string | null | undefined): ModState {
  if (!raw) return NOT_MODERATED
  const s = JSON.parse(raw) as Partial<ModState>
  return { muted: !!s.muted || !!s.deafened, deafened: !!s.deafened, videoOff: !!s.videoOff, screenOff: !!s.screenOff, screenSoundOff: !!s.screenSoundOff }
}
function parseMedia(raw: string | null | undefined): Media {
  // A copy: trackChanged changes what this returns.
  if (!raw) return { ...NO_MEDIA }
  const m = JSON.parse(raw) as Partial<Media>
  return { camera: !!m.camera, screen: !!m.screen }
}
const moderated = (mod: ModState) => mod.muted || mod.deafened || mod.videoOff || mod.screenOff || mod.screenSoundOff
const selfOf = async (fastify: FastifyInstance, userId: string) => parseSelf(await fastify.redis.hget(SELF_KEY, userId))
export const modStateOf = async (fastify: FastifyInstance, serverId: string, userId: string) => parseMod(await fastify.redis.hget(modKey(serverId), userId))

/**
 * A server's call limits (its own, else the instance's defaults), the instance's, and the quality its calls publish at
 * (video, and voices). A call in a DM or a group (serverId null) has the instance's limits alone and its quality.
 */
export async function callLimitsOf(db: FastifyInstance['db'], serverId: string | null): Promise<{ server: CallLimits; instance: CallLimits; video: CallQuality }> {
  if (!serverId) {
    const s = await getInstanceSettings(db)
    const instance = { people: s.callPeople, cameras: s.callCameras, screens: s.callScreens }
    return { server: instance, instance, video: { camera: cameraStep(s.cameraQuality).id, screen: screenStep(s.screenQuality).id, voice: voiceStep(s.voiceQuality).id } }
  }
  // The server's own (Instance admin's, or a module's grant; lib/entitlements.ts) over the instance's defaults.
  const [s, own] = await Promise.all([
    getInstanceSettings(db),
    limits(db, ['server.callPeople', 'server.callCameras', 'server.callScreens', 'server.cameraQuality', 'server.screenQuality', 'server.voiceQuality'], { serverId }),
  ])
  return {
    server: { people: own['server.callPeople'], cameras: own['server.callCameras'], screens: own['server.callScreens'] },
    instance: { people: s.callPeople, cameras: s.callCameras, screens: s.callScreens },
    video: { camera: cameraStep(own['server.cameraQuality']).id, screen: screenStep(own['server.screenQuality']).id, voice: voiceStep(own['server.voiceQuality']).id },
  }
}

/** What the instance's calls use now, all servers together. */
export async function instanceUsage(fastify: FastifyInstance) {
  const [people, cameras, screens] = await Promise.all([fastify.redis.scard(ALL_PEOPLE), fastify.redis.scard(ALL_CAMERAS), fastify.redis.scard(ALL_SCREENS)])
  return { people, cameras, screens }
}

/** What a server's calls use now. */
export async function serverUsage(fastify: FastifyInstance, serverId: string) {
  const [people, cameras, screens] = await Promise.all([fastify.redis.scard(peopleKey(serverId)), fastify.redis.scard(cameraKey(serverId)), fastify.redis.scard(serverScreenKey(serverId))])
  return { people, cameras, screens }
}

/** What a server's calls use of its limits, and the instance of its own (voice:capacity). */
export async function capacityOf(fastify: FastifyInstance, serverId: string): Promise<VoiceCapacity> {
  const [limits, mine, all] = await Promise.all([callLimitsOf(fastify.db, serverId), serverUsage(fastify, serverId), instanceUsage(fastify)])
  return {
    serverId,
    people: { used: mine.people, limit: limits.server.people },
    cameras: { used: mine.cameras, limit: limits.server.cameras },
    screens: { used: mine.screens, limit: limits.server.screens },
    instance: {
      people: { used: all.people, limit: limits.instance.people },
      cameras: { used: all.cameras, limit: limits.instance.cameras },
      screens: { used: all.screens, limit: limits.instance.screens },
    },
  }
}

/** Tells a server's members what its calls use now (after a join, a leave, a camera or share). */
export async function announceCapacity(fastify: FastifyInstance, serverId: string) {
  fastify.io.to(serverRoom(serverId)).emit(SocketEvents.VOICE_CAPACITY, await capacityOf(fastify, serverId))
}

/**
 * Whether there's room for one more person in a server's calls (0.9.0):
 * someone already in them (rejoining, or moving between its channels)
 * always fits. The server's limit first, then the instance's.
 */
export async function callRoomFor(fastify: FastifyInstance, serverId: string | null, userId: string): Promise<'ok' | 'server-full' | 'instance-full'> {
  const limits = await callLimitsOf(fastify.db, serverId)
  // A call in a DM or a group (serverId null) has only the instance's limit
  const [inServer, inAny, inServerCount, inAnyCount] = await Promise.all([
    serverId ? fastify.redis.sismember(peopleKey(serverId), userId) : 1, fastify.redis.sismember(ALL_PEOPLE, userId),
    serverId ? fastify.redis.scard(peopleKey(serverId)) : 0, fastify.redis.scard(ALL_PEOPLE),
  ])
  if (!inServer && inServerCount >= limits.server.people) return 'server-full'
  if (!inAny && inAnyCount >= limits.instance.people) return 'instance-full'
  return 'ok'
}

// ------------------------------------------------------------------ people in one call (0.9.18, slice 7b)

// Who was given a token for a call and hasn't reached LiveKit yet: user id -> until when (ms). Counted with the people
// in it, so a burst of tokens at once can't take a call past its number before anyone arrives; held 10 s, not renewed by
// asking again, and no more than ARRIVING_COUNTED of them counted, so tokens nobody uses can't keep a call full
const arrivingKey = (channelId: string) => `voice:arriving:${channelId}`
// How many places someone was held without arriving: user id -> count (a minute); past two, no more are held for them
const triesKey = (channelId: string) => `voice:arrivetries:${channelId}`
const ARRIVING_MS = 10_000
const ARRIVING_COUNTED = 5

/**
 * The most people one server call may hold, or null where nothing holds one (a call in a DM or a group). A voice
 * channel: the instance's ceiling on people in one call (Instance admin → Voice and video, proposed from the machine:
 * lib/talk.ts channelPeopleCeiling). Nobody passes it, moderators included: like the server's and the instance's
 * people in calls, it's the machine's, and a moderator acts on a call (mute, move, disconnect, the raid mute) from
 * outside it. A channel's own lower number (people at a time) is the server's and stays as it was: moderators and
 * someone moved there pass it. A stage: its audience only listens, so the cost is its speakers to everyone else, and
 * what holds is the forwarded voices the voice channels' two numbers allow (talking × (people − 1)) over the people on
 * stage now, one at least: a stage of one speaker holds far more than a room, one of ten speakers fewer.
 */
export async function callPeopleCapOf(fastify: FastifyInstance, channel: { id: string; type: string | null; serverId: string | null }) {
  if (!channel.serverId || !isCallChannel(channel.type)) return null
  if (channel.type === 'voice') return { limit: await channelPeopleCeiling(fastify.db), speakers: null }
  const speakers = Math.max(1, await speakerCount(fastify, channel.id))
  const budget = await callBudget(fastify.db)
  return { limit: Math.floor(budget / speakers) + 1, speakers, budget }
}

/** The biggest call in a server now, for Instance admin's In use now: how many are in it, and where. */
export async function biggestCallNow(fastify: FastifyInstance) {
  const sizes = new Map<string, number>()
  let cursor = '0'
  do {
    const [next, keys] = await fastify.redis.scan(cursor, 'MATCH', 'voice:channel:*', 'COUNT', 200)
    for (const key of keys) {
      const id = key.slice('voice:channel:'.length)
      const used = await fastify.redis.hlen(key)
      if (used && /^[0-9a-f-]{36}$/.test(id)) sizes.set(id, used)
    }
    cursor = next
  } while (cursor !== '0')
  if (!sizes.size) return null
  // A server's calls only: a call in a DM or a group is nobody's business here
  const rows = await fastify.db.select({ id: channels.id, name: channels.name }).from(channels).where(and(inArray(channels.id, [...sizes.keys()]), isNotNull(channels.serverId)))
  const best = rows.map((r) => ({ used: sizes.get(r.id)!, channelName: r.name })).sort((a, b) => b.used - a.used)[0]
  return best ?? null
}

/** Whether a stage can take one more on it with this many in the call (its speakers to everyone else, within the budget). */
export async function stageRoomForSpeaker(fastify: FastifyInstance, channelId: string, speakersAfter: number) {
  const budget = await callBudget(fastify.db)
  const people = await fastify.redis.hlen(channelKey(channelId))
  return { ok: speakersAfter * Math.max(0, people - 1) <= budget, people, budget, most: Math.floor(budget / Math.max(1, people - 1)) }
}

// A place among a call's people for someone on their way in (KEYS: the call's people, arriving, tries; ARGV: user,
// limit, now, until, how many arrivals count at most): 0 (or they're in it already), 1 the call is at its number. A
// place already held for them isn't renewed; after two held without arriving, the token comes without one
const RESERVE = `if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return 0 end
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[3])
local mine = redis.call('ZSCORE', KEYS[2], ARGV[1])
local others = redis.call('ZCARD', KEYS[2])
if mine then others = others - 1 end
if others > tonumber(ARGV[5]) then others = tonumber(ARGV[5]) end
if redis.call('HLEN', KEYS[1]) + others >= tonumber(ARGV[2]) then return 1 end
if mine then return 0 end
local tries = redis.call('HINCRBY', KEYS[3], ARGV[1], 1)
redis.call('PEXPIRE', KEYS[3], 60000)
if tries <= 2 then
  redis.call('ZADD', KEYS[2], ARGV[4], ARGV[1])
  redis.call('PEXPIRE', KEYS[2], 60000)
end
return 0`

/** At the token: a place among the call's people, held a moment for them to arrive. False when the call is full. */
export async function reserveCallPlace(fastify: FastifyInstance, channelId: string, userId: string, limit: number) {
  const now = Date.now()
  return (await fastify.redis.eval(RESERVE, 3, channelKey(channelId), arrivingKey(channelId), triesKey(channelId), userId, String(limit), String(now), String(now + ARRIVING_MS), String(ARRIVING_COUNTED))) === 0
}

// Someone LiveKit says joined (KEYS: the call's people, arriving, tries; ARGV: user, entry, limit, now, how many
// arrivals count at most): in, unless they're new to it and its people with the places held for others' arrival
// already make its number (1). Their own arrival is over either way
const ADMIT = `redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('HDEL', KEYS[3], ARGV[1])
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then
  redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[4])
  local others = redis.call('ZCARD', KEYS[2])
  if others > tonumber(ARGV[5]) then others = tonumber(ARGV[5]) end
  if redis.call('HLEN', KEYS[1]) + others >= tonumber(ARGV[3]) then return 1 end
end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 0`

/** The kinds of channel that hold a call: a voice channel, and (0.9.11) a stage. */
const CALL_TYPES: ('voice' | 'stage')[] = ['voice', 'stage']
export const isCallChannel = (type: string | null | undefined): type is 'voice' | 'stage' => type === 'voice' || type === 'stage'

/** A channel that holds a call: a voice channel or a stage (with its server), or a DM or a group (serverId null, 0.9.18). */
async function voiceChannel(fastify: FastifyInstance, channelId: string) {
  const [channel] = await fastify.db
    .select({ id: channels.id, serverId: channels.serverId, isPrivate: channels.isPrivate, name: channels.name, type: channels.type })
    .from(channels)
    .where(and(eq(channels.id, channelId), or(inArray(channels.type, CALL_TYPES), isNull(channels.serverId))))
    .limit(1)
  return channel
}

/**
 * What a call in a DM or a group tells lib/dmCalls.ts (set there, so this file needn't import it): someone joined
 * its room, or left it (`empty`: the last one out; `dropped`: their connection went, rather than they left). A
 * server's call has none of this.
 */
export interface DmCallHooks {
  // Whether they may be in the conversation's room at all: its people, nobody blocked in a DM
  allowed: (fastify: FastifyInstance, channelId: string, userId: string) => Promise<boolean>
  joined: (fastify: FastifyInstance, channelId: string, userId: string) => Promise<void>
  left: (fastify: FastifyInstance, channelId: string, userId: string, empty: boolean, dropped: boolean) => Promise<void>
}
let dmHooks: DmCallHooks | null = null
export const setDmCallHooks = (hooks: DmCallHooks) => { dmHooks = hooks }

function participant(userId: string, channelId: string, joinedAt: string, self: VoiceSelfState, mod: ModState, media: Media, info: string | null = null): VoiceParticipant {
  const said = media.screen ? parseScreenInfo(info) : { name: '', echo: false }
  return {
    userId, channelId, joinedAt, ...self, serverMuted: mod.muted, serverDeafened: mod.deafened,
    camera: media.camera, screen: media.screen, screenName: said.name, screenEcho: said.echo,
    serverVideoOff: mod.videoOff, serverScreenOff: mod.screenOff, serverScreenSoundOff: mod.screenSoundOff,
  }
}

/** A share's name as it's kept: one line, no control characters, short. */
export const cleanScreenName = (name: unknown) =>
  typeof name === 'string' ? name.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, SCREEN_NAME_MAX) : ''

/** Someone in a call: their own and any moderator's mute and deafen, their camera and screen. */
async function describe(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, joinedAt: string): Promise<VoiceParticipant> {
  const self = await selfOf(fastify, userId)
  const mod = serverId ? await modStateOf(fastify, serverId, userId) : NOT_MODERATED
  return participant(userId, channelId, joinedAt, self, mod, parseMedia(await fastify.redis.hget(MEDIA_KEY, userId)), await fastify.redis.hget(SCREEN_INFO_KEY, userId))
}

/** Who is in a voice channel, earliest first. */
export async function participantsIn(fastify: FastifyInstance, channelId: string, serverId?: string | null): Promise<VoiceParticipant[]> {
  const entries = Object.entries(await fastify.redis.hgetall(channelKey(channelId)))
  if (!entries.length) return []
  serverId ??= (await voiceChannel(fastify, channelId))?.serverId ?? null
  const ids = entries.map(([userId]) => userId)
  const selves = await fastify.redis.hmget(SELF_KEY, ...ids)
  const mods = serverId ? await fastify.redis.hmget(modKey(serverId), ...ids) : []
  const media = await fastify.redis.hmget(MEDIA_KEY, ...ids)
  const names = await fastify.redis.hmget(SCREEN_INFO_KEY, ...ids)
  return entries
    .map(([userId, raw], i) => participant(userId, channelId, (JSON.parse(raw) as Entry).joinedAt, parseSelf(selves[i]), parseMod(mods[i]), parseMedia(media[i]), names[i]))
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
}

/** Their LiveKit session in a channel's call (each join is a new one), if they're in it. */
export async function sessionIn(fastify: FastifyInstance, channelId: string, userId: string) {
  const raw = await fastify.redis.hget(channelKey(channelId), userId)
  return raw ? (JSON.parse(raw) as Entry).sid : null
}

/**
 * The tab or device that last asked to join a call, per person (0.9.16): a call that dropped and is getting back by
 * itself (the client's rejoin) gets back only if it's still that one, so a phone that comes back online doesn't pull
 * the call away from the computer it was joined from meanwhile. Outside voice:* so a restart keeps it; a day at most.
 */
const tabKey = (userId: string) => `voicetab:${userId}`
export const setVoiceTab = (fastify: FastifyInstance, userId: string, tab: string) => fastify.redis.set(tabKey(userId), tab, 'EX', 86400)
export const voiceTabOf = (fastify: FastifyInstance, userId: string) => fastify.redis.get(tabKey(userId))

/** The voice channel someone is in now, if any. */
export const currentChannelOf = (fastify: FastifyInstance, userId: string) => fastify.redis.get(userKey(userId))

async function announce(fastify: FastifyInstance, event: string, participant: VoiceParticipant) {
  const channel = await voiceChannel(fastify, participant.channelId)
  if (channel) fastify.io.to(await channelAudience(fastify, channel, { ageGated: true })).emit(event, participant)
}

/** Tell the channel how someone in it is now (after a mute or deafen). */
async function announceState(fastify: FastifyInstance, userId: string) {
  const channelId = await currentChannelOf(fastify, userId)
  const raw = channelId && await fastify.redis.hget(channelKey(channelId), userId)
  if (!channelId || !raw) return
  const channel = await voiceChannel(fastify, channelId)
  if (!channel) return
  await announce(fastify, SocketEvents.VOICE_STATE_UPDATE, await describe(fastify, channel.serverId, channelId, userId, (JSON.parse(raw) as Entry).joinedAt))
}

/**
 * Someone muted or deafened themselves (voice:state). Remembered for their
 * next join too, and told to the channel they're in, if any.
 */
export async function setSelfState(fastify: FastifyInstance, userId: string, state: VoiceSelfState) {
  const self = parseSelf(JSON.stringify(state))
  await fastify.redis.hset(SELF_KEY, userId, JSON.stringify(self))
  await announceState(fastify, userId)
  // People talking at once (0.9.18, part seven): unmuting takes a place, muting gives it back
  await talkSelfState(fastify, userId, self.muted)
}

/** How many people are in it, not counting this person (who may be rejoining). */
export async function othersIn(fastify: FastifyInstance, channelId: string, userId: string) {
  const [count, me] = await Promise.all([fastify.redis.hlen(channelKey(channelId)), fastify.redis.hexists(channelKey(channelId), userId)])
  return count - me
}

/** What a person's roles let them do in a call. `wait`: the new-member wait holds them to listening (0.9.18, part seven). */
// `listen` (0.10.0): false for someone with no access to the call at all (a ban, a kick, a channel gone private), who
// then hears nothing either while they're taken out
export interface CallRights { speak: boolean; video: boolean; wait?: VoiceWait; listen?: boolean }
/** In a call in a DM or a group (0.9.18) everyone speaks and may show a camera or share a screen. */
export const DM_RIGHTS: Readonly<CallRights> = Object.freeze({ speak: true, video: true })
export const rightsOf = (access: Parameters<typeof can>[0] | null | undefined): CallRights =>
  ({ speak: !!access && can(access, Permissions.SPEAK), video: !!access && can(access, Permissions.VIDEO), ...(!access && { listen: false }) })

/**
 * What someone may do in this call. A voice channel's is their roles'. On a
 * stage (0.9.11) it's where they stand: the people on stage speak (being
 * brought up is the leave to, whatever Speak says elsewhere) and, with
 * Video, show a camera or a screen; the audience only listens.
 */
export async function callRights(fastify: FastifyInstance, access: (Parameters<typeof can>[0] & { channel?: { id: string; type?: string; serverId?: string | null }; adminView?: unknown }) | null | undefined, userId: string): Promise<CallRights> {
  const roles = rightsOf(access)
  // A voice channel holds someone in the new-member wait to listening (0.9.18, part seven): no microphone, camera or
  // screen until it ends. A stage already keeps newcomers in its audience; whoever brings one up chose to.
  if (access?.channel?.type === 'voice' && access.channel.serverId && !access.adminView && (roles.speak || roles.video)) {
    const wait = await waitOf(fastify, access.channel.serverId, userId)
    if (wait) return { ...roles, speak: false, video: false, wait }
  }
  if (access?.channel?.type !== 'stage') return roles
  const on = await isSpeaker(fastify, access.channel.id, userId)
  return { ...roles, speak: on, video: on && roles.video }
}

/** Puts someone's rights in this call into effect again: after they go on or off a stage. */
export async function refreshGrants(fastify: FastifyInstance, serverId: string, channelId: string, userId: string) {
  await applyGrants(fastify, serverId, channelId, userId, await callRights(fastify, await getChannelAccess(fastify.db, userId, channelId), userId))
  await announceState(fastify, userId)
}

/**
 * What someone may do in a call, as LiveKit enforces it: speak with Speak
 * unless a moderator muted them; hear unless a moderator deafened them; a
 * camera with Video unless a moderator stopped it; a screen share (and its
 * sound) with Video while holding one of the channel's places, unless a
 * moderator stopped that; the share without its sound when a moderator
 * turned only the sound off (someone sharing forgot what's playing: the
 * picture carries on).
 */
// `talk` (0.9.18, part seven): false while the channel is at its number of people talking and they hold no place
export interface HeldPlaces { camera: boolean; screen: boolean; talk?: boolean }
export function grantsFor(rights: CallRights, mod: ModState, held: HeldPlaces) {
  const sources: TrackSource[] = []
  if (rights.speak && !mod.muted && !mod.deafened && held.talk !== false) sources.push(TrackSource.MICROPHONE)
  // A camera needs one of the server's camera places too (0.9.0)
  if (rights.video && !mod.videoOff && held.camera) sources.push(TrackSource.CAMERA)
  if (rights.video && !mod.screenOff && held.screen) {
    sources.push(TrackSource.SCREEN_SHARE)
    // A share's sound is a voice in the room too: not from someone held out of a full channel (0.9.18, part seven)
    if (!mod.screenSoundOff && held.talk !== false) sources.push(TrackSource.SCREEN_SHARE_AUDIO)
  }
  return {
    canSubscribe: rights.listen !== false && !mod.deafened,
    canPublish: sources.length > 0,
    canPublishSources: sources,
    canPublishData: false,
    canUpdateMetadata: false,
  }
}

export const holdsScreen = async (fastify: FastifyInstance, channelId: string, userId: string) =>
  (await fastify.redis.sismember(screenKey(channelId), userId)) === 1
// A call in a DM or a group (serverId null) holds its camera place in the instance's set alone (one call at a time)
export const holdsCamera = async (fastify: FastifyInstance, serverId: string | null, userId: string) =>
  (await fastify.redis.sismember(serverId ? cameraKey(serverId) : ALL_CAMERAS, userId)) === 1
export const heldBy = async (fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string): Promise<HeldPlaces> =>
  ({ camera: await holdsCamera(fastify, serverId, userId), screen: await holdsScreen(fastify, channelId, userId), talk: !(await heldOut(fastify, channelId, userId)) })

/** Puts someone's current permissions into effect in their call. Nobody moderates a call in a DM or a group. */
export async function applyGrants(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, rights: CallRights) {
  const grants = grantsFor(rights, serverId ? await modStateOf(fastify, serverId, userId) : NOT_MODERATED, await heldBy(fastify, serverId, channelId, userId))
  fastify.log.debug({ channelId, userId, sources: grants.canPublishSources }, 'LiveKit grants put into effect')
  // What was put into effect, and what it was worked out from in Redis: the sweep's cheap look (lib/talk reconcileGrants)
  if (serverId) {
    await fastify.redis.hset(grantsKey(channelId), userId, JSON.stringify({
      sources: grants.canPublishSources, sub: grants.canSubscribe, pub: grants.canPublish, inputs: await grantInputs(fastify, serverId, channelId, userId),
    }))
  }
  // A failed update (LiveKit busy, the person a moment from joining) is put right by the next sweep
  await roomService()?.updateParticipant(channelId, userId, { permission: grants }).catch(() => {})
}

// Takes a place in every one of the sets (KEYS, innermost first; ARGV[1] the
// user, then each set's limit) if each has one free, or they hold one in the
// first already: 0. Else the number of the first full set.
const CLAIM = `if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 1 then return 0 end
for i = 1, #KEYS do
  if redis.call('SCARD', KEYS[i]) >= tonumber(ARGV[i + 1]) then return i end
end
for i = 1, #KEYS do redis.call('SADD', KEYS[i], ARGV[1]) end
return 0`

/** A screen-share place in the channel's, the server's and the instance's (CLAIM's answer: 0 taken or held, else the full set). */
async function takeScreenPlace(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string) {
  const [{ screenSharesPerChannel }, limits] = await Promise.all([getInstanceSettings(fastify.db), callLimitsOf(fastify.db, serverId)])
  // A call in a DM or a group: the conversation's places, then the instance's
  return serverId
    ? await fastify.redis.eval(CLAIM, 3, screenKey(channelId), serverScreenKey(serverId), ALL_SCREENS,
      userId, String(screenSharesPerChannel), String(limits.server.screens), String(limits.instance.screens)) as number
    : await fastify.redis.eval(CLAIM, 2, screenKey(channelId), ALL_SCREENS, userId, String(screenSharesPerChannel), String(limits.instance.screens)) as number
}

/** A camera place in the server's and the instance's (CLAIM's answer: 0 taken or held, else the full set). */
async function takeCameraPlace(fastify: FastifyInstance, serverId: string | null, userId: string) {
  const limits = await callLimitsOf(fastify.db, serverId)
  // A call in a DM or a group: one of the instance's places alone
  return serverId
    ? await fastify.redis.eval(CLAIM, 2, cameraKey(serverId), ALL_CAMERAS, userId, String(limits.server.cameras), String(limits.instance.cameras)) as number
    : await fastify.redis.eval(CLAIM, 1, ALL_CAMERAS, userId, String(limits.instance.cameras)) as number
}

/**
 * Someone coming back into a call with a camera or a screen share it had (LiveKit's own full reconnect republishes
 * them, with the token it was given): the places they gave up when the dropped connection left are taken again, as
 * asking for them would (POST …/voice/camera, …/voice/screen): with Video here now, no moderator's stop, and a place
 * free. Without one, the grants put on them next leave that source out, and LiveKit takes the track down.
 */
async function retakePlaces(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, sources: readonly number[], rights: CallRights) {
  if (!rights.video) return
  const mod = serverId ? await modStateOf(fastify, serverId, userId) : NOT_MODERATED
  if (sources.includes(TrackSource.CAMERA) && !mod.videoOff) await takeCameraPlace(fastify, serverId, userId)
  if (sources.includes(TrackSource.SCREEN_SHARE) && !mod.screenOff && (await takeScreenPlace(fastify, serverId, channelId, userId)) === 0) {
    // What the share was called, and whether its sound carries the call, as the dropped connection left it
    const said = await fastify.redis.getdel(keptScreenInfoKey(userId))
    if (said) await fastify.redis.hset(SCREEN_INFO_KEY, userId, said)
  }
  // A place taken back for a camera or a share the new connection never republishes goes back after a while
  recheckPlaces(fastify, channelId, userId)
}

// A share's name and sound, kept two minutes after its connection dropped, for a reconnect that takes its place back
const keptScreenInfoKey = (userId: string) => `voice:screen-info-kept:${userId}`
// How long a place taken back (or kept for a reconnect) waits for its camera or share to be published again
const RECHECK_MS = 15_000

/**
 * A while after a reconnect took a camera or screen place back, or kept it while the old connection's track ended: the
 * place goes back, through the usual release (grants and all), when the connection LiveKit has now publishes no such
 * track. Nothing happens when they've left the call meanwhile (their leave gave it back) or LiveKit can't be asked.
 */
function recheckPlaces(fastify: FastifyInstance, channelId: string, userId: string) {
  setTimeout(() => {
    void releaseUnpublished(fastify, channelId, userId).catch((err) => fastify.log.warn({ err, channelId, userId }, 'checking places after a reconnect failed'))
  }, RECHECK_MS).unref()
}

export async function releaseUnpublished(fastify: FastifyInstance, channelId: string, userId: string) {
  const service = roomService()
  if (!service || (await currentChannelOf(fastify, userId)) !== channelId) return
  const p = await service.getParticipant(channelId, userId).catch(() => null)
  if (!p) return
  const has = (source: TrackSource) => p.tracks.some((t) => t.source === source)
  const channel = await voiceChannel(fastify, channelId)
  if (!channel) return
  const serverId = channel.serverId
  const camera = !has(TrackSource.CAMERA) && (await holdsCamera(fastify, serverId, userId))
  const screen = !has(TrackSource.SCREEN_SHARE) && (await holdsScreen(fastify, channelId, userId))
  if (!camera && !screen) return
  const rights = serverId === null ? DM_RIGHTS : await callRights(fastify, await getChannelAccess(fastify.db, userId, channelId), userId)
  if (camera) await releaseCamera(fastify, serverId, channelId, userId, rights)
  if (screen) await releaseScreen(fastify, serverId, channelId, userId, rights)
  fastify.log.info({ channelId, userId, camera, screen }, 'a place taken back at a reconnect was never used again: given back')
  await announceState(fastify, userId)
}

/**
 * Asks for one of a channel's screen-share places (0.5.0): one in the
 * channel (the instance's screenSharesPerChannel), and from 0.9.0 one in
 * the server's and the instance's screen shares at once. With one, LiveKit
 * lets them publish their screen; without, the answer says which ran out
 * and, for the channel's, who's sharing.
 */
export async function claimScreen(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, rights: CallRights, info: ScreenInfo = { name: '', echo: false }) {
  const full = await takeScreenPlace(fastify, serverId, channelId, userId)
  if (full === 1) return { ok: false as const, reason: 'taken' as const, sharing: await fastify.redis.smembers(screenKey(channelId)) }
  if (full === 2 && serverId) return { ok: false as const, reason: 'server-full' as const }
  if (full) return { ok: false as const, reason: 'instance-full' as const }
  // What the person sharing said about it, before LiveKit says it's on, so it's there when the channel is told.
  // Asking again while holding the place changes it (the sound turned on after all), and the channel hears.
  if (info.name || info.echo) await fastify.redis.hset(SCREEN_INFO_KEY, userId, JSON.stringify(info))
  else await fastify.redis.hdel(SCREEN_INFO_KEY, userId)
  await announceState(fastify, userId)
  await applyGrants(fastify, serverId, channelId, userId, rights)
  if (serverId) await announceCapacity(fastify, serverId)
  return { ok: true as const }
}

/** Gives back a screen-share place (they stopped, left, or were stopped). */
export async function releaseScreen(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, rights?: CallRights) {
  const had = (await fastify.redis.srem(screenKey(channelId), userId)) === 1
  // The instance's place too, for a call in a DM or a group as for a server's
  await fastify.redis.srem(ALL_SCREENS, userId)
  if (serverId) await fastify.redis.srem(serverScreenKey(serverId), userId)
  await fastify.redis.hdel(SCREEN_INFO_KEY, userId)
  await nobodyWatches(fastify, channelId, userId)
  if (had && rights) await applyGrants(fastify, serverId, channelId, userId, rights)
  if (had && serverId) await announceCapacity(fastify, serverId)
  return had
}

/**
 * Asks for one of the server's camera places (0.9.0): one in the server's
 * cameras at once and one in the instance's. With one, LiveKit lets them
 * publish their camera.
 */
export async function claimCamera(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, rights: CallRights) {
  const full = await takeCameraPlace(fastify, serverId, userId)
  if (full === 1 && serverId) return { ok: false as const, reason: 'server-full' as const }
  if (full) return { ok: false as const, reason: 'instance-full' as const }
  await applyGrants(fastify, serverId, channelId, userId, rights)
  if (serverId) await announceCapacity(fastify, serverId)
  return { ok: true as const }
}

/** Gives back a camera place (they turned it off, left, or were stopped). */
export async function releaseCamera(fastify: FastifyInstance, serverId: string | null, channelId: string, userId: string, rights?: CallRights) {
  const had = (await fastify.redis.srem(serverId ? cameraKey(serverId) : ALL_CAMERAS, userId)) === 1
  await fastify.redis.srem(ALL_CAMERAS, userId)
  if (had && rights) await applyGrants(fastify, serverId, channelId, userId, rights)
  if (had && serverId) await announceCapacity(fastify, serverId)
  return had
}

/** Tells someone sharing who is watching, and nobody else. */
async function announceWatchers(fastify: FastifyInstance, channelId: string, sharerId: string) {
  const all = await fastify.redis.hgetall(watchKey(channelId))
  const watchers = Object.entries(all).filter(([, watched]) => watched === sharerId).map(([watcher]) => watcher)
  const told: VoiceWatchers = { channelId, userId: sharerId, watchers }
  fastify.io.to(userRoom(sharerId)).emit(SocketEvents.VOICE_WATCHERS, told)
}

/**
 * Someone chose to watch a share in their call, or stopped (voice:watch).
 * Kept only so the person sharing can be told who is watching: what anyone
 * receives is between their app and LiveKit.
 */
export async function setWatching(fastify: FastifyInstance, userId: string, sharerId: string | null, inChannel?: string): Promise<'ok' | 'not-in-call' | 'not-sharing'> {
  const channelId = inChannel ?? await currentChannelOf(fastify, userId)
  if (!channelId) return 'not-in-call'
  const before = await fastify.redis.hget(watchKey(channelId), userId)
  if (sharerId) {
    if (sharerId === userId || !(await holdsScreen(fastify, channelId, sharerId))) return 'not-sharing'
    await fastify.redis.hset(watchKey(channelId), userId, sharerId)
  } else if (before) {
    await fastify.redis.hdel(watchKey(channelId), userId)
  }
  if (before && before !== sharerId) await announceWatchers(fastify, channelId, before)
  if (sharerId && sharerId !== before) await announceWatchers(fastify, channelId, sharerId)
  return 'ok'
}

/** A share ended: nobody is watching it now. */
async function nobodyWatches(fastify: FastifyInstance, channelId: string, sharerId: string) {
  const all = await fastify.redis.hgetall(watchKey(channelId))
  const watchers = Object.entries(all).filter(([, watched]) => watched === sharerId).map(([watcher]) => watcher)
  if (watchers.length) await fastify.redis.hdel(watchKey(channelId), ...watchers)
}

/** Whether LiveKit now has another connection of this person in the room than `sid` (a reconnect replaced it). */
async function superseded(channelId: string, userId: string, sid: string) {
  const current = await roomService()?.getParticipant(channelId, userId).catch(() => null)
  return !!current?.sid && current.sid !== sid
}

/** A track as LiveKit's webhook hands it over (TrackInfo): what's read of it here and in lib/videoLimits. */
export type PublishedTrack = { sid: string; type: TrackType; muted?: boolean } & Partial<Omit<VideoClaim, 'type'>>

/**
 * LiveKit says someone started or stopped their camera or screen share.
 * A screen share that ends gives its place back.
 */
export async function trackChanged(fastify: FastifyInstance, channelId: string, userId: string, source: TrackSource, on: boolean, track?: PublishedTrack, participantSid?: string) {
  // A track that ended with a connection LiveKit has already replaced (0.9.18): a full reconnect's new session comes in
  // as the old one closes, and the old one's tracks end after it. What they held is the new session's now, and the
  // grants put on for them would land on the new session (LiveKit updates by identity) and take its camera down
  if (!on && participantSid && (await superseded(channelId, userId, participantSid))) {
    fastify.log.debug({ channelId, userId, source, participantSid }, 'a track of a replaced connection ended: left to the new one')
    if (source === TrackSource.CAMERA || source === TrackSource.SCREEN_SHARE) recheckPlaces(fastify, channelId, userId)
    return
  }
  // Sound sent as a camera or a screen (0.9.18, part seven): a page that tries to talk past the places by naming its
  // voice a video. LiveKit mutes it, and the source is taken from their grants a moment, which takes the track down
  if (on && track && track.type === TrackType.AUDIO && (source === TrackSource.CAMERA || source === TrackSource.SCREEN_SHARE)) {
    await takeDownTrack(fastify, channelId, userId, source, track.sid, 'audio as video')
    return
  }
  // Video past the call's step, or sent as a microphone or a share's sound (0.10.0, K7; S39): taken down the same way,
  // before it's counted as a camera, a share or a voice (lib/videoLimits)
  if (on && track && track.type === TrackType.VIDEO) {
    const over = await videoOverCall(fastify, channelId, userId, { ...track, source, width: track.width ?? 0, height: track.height ?? 0 })
    if (over) {
      await takeDownTrack(fastify, channelId, userId, source, track.sid, over.why, { claim: claimOf(track), step: over.step?.id ?? null })
      return
    }
  }
  // A microphone (0.9.18, part seven): one that goes out unmuted takes a place to talk; one unpublished gives it back
  if (source === TrackSource.MICROPHONE) {
    if (await fastify.redis.hexists(channelKey(channelId), userId)) await talkTrack(fastify, channelId, userId, on, (await selfOf(fastify, userId)).muted, track)
    return
  }
  if (source !== TrackSource.CAMERA && source !== TrackSource.SCREEN_SHARE) return
  if (!(await fastify.redis.hexists(channelKey(channelId), userId))) return
  const media = parseMedia(await fastify.redis.hget(MEDIA_KEY, userId))
  if (source === TrackSource.CAMERA) media.camera = on
  else media.screen = on
  await fastify.redis.hset(MEDIA_KEY, userId, JSON.stringify(media))
  if (!on) {
    // A share or camera that ends gives its place back.
    const channel = await voiceChannel(fastify, channelId)
    // In a DM or a group everyone in it may speak and show video
    const rights = channel?.serverId === null ? DM_RIGHTS : await callRights(fastify, channel && await getChannelAccess(fastify.db, userId, channelId), userId)
    if (source === TrackSource.SCREEN_SHARE) await releaseScreen(fastify, channel?.serverId ?? null, channelId, userId, rights)
    else if (channel) await releaseCamera(fastify, channel.serverId, channelId, userId, rights)
  }
  await announceState(fastify, userId)
}

/**
 * A video track judged against the step its sender is held to in this call (lib/videoLimits judgeVideo): the step at
 * their join, or the call's now if higher. The call's quality is read only when the track is past the noted step.
 */
export async function videoOverCall(fastify: FastifyInstance, channelId: string, userId: string, track: VideoClaim, serverId?: string | null) {
  return judgeVideo(fastify, channelId, userId, track, async () => {
    const id = serverId !== undefined ? serverId : (await voiceChannel(fastify, channelId))?.serverId ?? null
    return (await callLimitsOf(fastify.db, id)).video
  })
}

/** What a video track claimed, for an operator's log line. */
export const claimOf = (track: Partial<VideoClaim>) => ({
  width: track.width ?? 0, height: track.height ?? 0, mimeType: track.mimeType ?? '',
  layers: (track.layers ?? []).map((l) => `${l.width}x${l.height}@${Math.round(l.bitrate / 1000)}k`),
  codecs: (track.codecs ?? []).map((c) => c.mimeType ?? ''),
})

/**
 * A moderator's mute, deafen, video off, screen share off or share's sound
 * off (3.11, 3.45),
 * for everyone and in LiveKit too (taking a publish right away also stops
 * that camera or share). Returns the new state.
 */
export async function setModState(fastify: FastifyInstance, serverId: string, channelId: string, userId: string, change: Partial<ModState>) {
  const next = { ...(await modStateOf(fastify, serverId, userId)), ...change }
  // Undeafening leaves them unmuted too, unless they were muted on their own.
  if (change.deafened === false && change.muted === undefined) next.muted = false
  if (moderated(next)) await fastify.redis.hset(modKey(serverId), userId, JSON.stringify(next))
  else await fastify.redis.hdel(modKey(serverId), userId)
  // A stopped screen share or camera gives its place back.
  if (change.screenOff) {
    await fastify.redis.multi().srem(screenKey(channelId), userId).srem(serverScreenKey(serverId), userId).srem(ALL_SCREENS, userId).hdel(SCREEN_INFO_KEY, userId).exec()
    await nobodyWatches(fastify, channelId, userId)
  }
  if (change.videoOff) await fastify.redis.multi().srem(cameraKey(serverId), userId).srem(ALL_CAMERAS, userId).exec()
  await applyGrants(fastify, serverId, channelId, userId, await callRights(fastify, await getChannelAccess(fastify.db, userId, channelId), userId))
  await announceState(fastify, userId)
  if (change.screenOff || change.videoOff) await announceCapacity(fastify, serverId)
  // A moderator's mute frees a place to talk; their unmute takes one back if the person is unmuted and one is free
  if (change.muted !== undefined || change.deafened !== undefined) await talkModerated(fastify, channelId, userId, change, (await selfOf(fastify, userId)).muted)
  return parseMod(JSON.stringify(next))
}

// Someone who had a track taken down in this call (sound sent as video, video past the call's limits, or what the video
// meter found really sent past it, 0.10.0 K11): a second time takes them out of it for a minute, a third within the
// hour for the rest of the hour (K11-D4). One count for all, per account and call, for an hour from the first:
// leaving, dropping or reconnecting doesn't clear it (outside voice:*, so a restart of the server doesn't either)
const strikeKey = (channelId: string, userId: string) => `voicestrike:${channelId}:${userId}`
/** Of these people in a call, who has a strike this hour (the meter watches their tracks without pause, 0.10.0 K11) */
export async function struckIn(fastify: FastifyInstance, channelId: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return []
  const got = await fastify.redis.mget(...ids.map((id) => strikeKey(channelId, id)))
  return ids.filter((_, i) => got[i] != null)
}
const STRIKE_S = 60 * 60
// Tracks of different sources of one person's taken down within this of each other are one incident and one strike
// (0.10.0 K11 fix 2): a camera and a microphone the meter finds in the same ask, or a camera and a screen claiming past
// the step at once, don't take someone out on a first offence. A source taken down again is always a new strike: it's a
// new track, published again once the source came back to their grants (2 s).
export const STRIKE_INCIDENT_MS = 2000
const incidentKey = (channelId: string, userId: string) => `voicestrike:incident:${channelId}:${userId}`
// One more strike, counted atomically unless this is another source of an incident already counted: the count, how
// long the hour from the first has left, and whether this one counted (K7's strikes were '1' with the same expiry, so
// one from before the update counts as one)
const STRIKE = `local n
if redis.call('EXISTS', KEYS[2]) == 1 and redis.call('SISMEMBER', KEYS[2], ARGV[3]) == 0 then
  redis.call('SADD', KEYS[2], ARGV[3])
  n = tonumber(redis.call('GET', KEYS[1]) or '0')
  return {n, redis.call('PTTL', KEYS[1]), 0}
end
redis.call('DEL', KEYS[2])
redis.call('SADD', KEYS[2], ARGV[3])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1]), 1}`
const strike = async (fastify: FastifyInstance, channelId: string, userId: string, source: TrackSource) => {
  const [count, ttl, fresh] = await fastify.redis.eval(STRIKE, 2, strikeKey(channelId, userId), incidentKey(channelId, userId), String(STRIKE_S), String(STRIKE_INCIDENT_MS), String(source)) as [number, number, number]
  return { count: Number(count), leftMs: Math.max(0, Number(ttl)), fresh: Number(fresh) === 1 }
}
// Taken out for it: kept out of that call a minute (the second time), or the rest of the hour (the third), whichever
// way they come back (a kept token, the join route). The value says which.
const outKey = (channelId: string, userId: string) => `voicestrikeout:${channelId}:${userId}`
export const STRIKE_OUT_MS = 60_000
/** Whether someone was taken out of this call for what they sent past its limits, and is still kept out. */
export const outForVideo = async (fastify: FastifyInstance, channelId: string, userId: string) => (await fastify.redis.exists(outKey(channelId, userId))) === 1
/** …and for how long: 'hour' (the third time within the hour) or 'minute'; null when they aren't kept out. */
export const outForHow = async (fastify: FastifyInstance, channelId: string, userId: string): Promise<'minute' | 'hour' | null> => {
  const v = await fastify.redis.get(outKey(channelId, userId))
  return v == null ? null : v === 'hour' ? 'hour' : 'minute'
}
// A track taken down a moment ago, so the webhook and the sweep seeing it at once count it once
const takenDownKey = (channelId: string, trackSid: string) => `voice:takendown:${channelId}:${trackSid}`

/**
 * Why a track was taken down: sound sent as a camera or a screen (0.9.18, part seven), video claiming past the limits
 * (K7), or what the video meter found really sent past them ('sent', 0.10.0 K11: a camera, a screen, a microphone, a
 * share's sound).
 */
export type TakeDownWhy = 'audio as video' | VideoOver | 'sent'

/**
 * Takes down a track a call doesn't carry (0.9.18, part seven; 0.10.0, K7): sound published as a camera or a screen, or
 * video past the call's step or sent as a microphone or a share's sound. LiveKit mutes it, its source comes off their
 * grants a moment (so LiveKit unpublishes it), and the camera or screen place it would use is given back; then the
 * grants go back as they should be. In a server's call and in a DM's or a group's alike. They're told (voice:video_limit;
 * sound sent as video only when it takes them out). A second in the same call takes them out of it; they can join again.
 * `detail`: what the track claimed and the step it was judged by, for the operator's log line.
 */
export async function takeDownTrack(fastify: FastifyInstance, channelId: string, userId: string, source: TrackSource, trackSid: string, why: TakeDownWhy, detail?: Record<string, unknown>) {
  const service = roomService()
  const channel = await voiceChannel(fastify, channelId)
  if (!service || !channel) return
  // The webhook, the sweep and the meter can all see one track: once
  if (!(await fastify.redis.set(takenDownKey(channelId, trackSid), '1', 'PX', 30_000, 'NX'))) return
  const serverId = channel.serverId
  // What they're told it was. K7's claims keep their words (a camera, or a screen for anything of a share's); what the
  // meter found sent says the very source, sound included (K11-D3)
  const kind: VoiceVideoLimit['source'] = why === 'sent'
    ? source === TrackSource.MICROPHONE ? 'microphone' : source === TrackSource.SCREEN_SHARE_AUDIO ? 'screen-sound' : source === TrackSource.SCREEN_SHARE ? 'screen' : 'camera'
    : source === TrackSource.SCREEN_SHARE || source === TrackSource.SCREEN_SHARE_AUDIO ? 'screen' : 'camera'
  const tell = async (out: boolean, hour = false) => {
    const q = (await callLimitsOf(fastify.db, serverId)).video
    const label = kind === 'microphone' || kind === 'screen-sound'
      ? (await soundStepFor(fastify, channelId, userId, source, q))?.label
      : (await stepFor(fastify, channelId, userId, kind === 'screen' ? TrackSource.SCREEN_SHARE : TrackSource.CAMERA, q))?.label
    const said: VoiceVideoLimit = { channelId, serverId, source: kind, out, ...(hour && { hour: true as const }), step: { label: label ?? '' } }
    fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_VIDEO_LIMIT, said)
  }
  const what = why === 'audio as video' ? 'an audio track published as video'
    : why === 'sent' ? `a ${kind === 'screen-sound' ? 'share\'s sound' : kind} really sending past the call's limits (the video meter)`
    : 'a video track past the call\'s limits'
  // A second one in the same call within the hour is no accident: out of the call, and kept out of it a minute; a third
  // within the hour keeps them out of it for the rest of the hour (K11-D4)
  const { count, leftMs, fresh } = await strike(fastify, channelId, userId, source)
  // Another track of an incident that already took them out: that removal takes this one with it
  if (count >= 2 && !fresh) return
  if (count >= 2) {
    const hour = count >= 3
    fastify.log.warn({ channelId, userId, source, why, strikes: count, ...detail }, `${count === 2 ? 'a second' : 'a third or later'} track taken down (${what}): taken out of the call${hour ? ' for the rest of the hour' : ''}`)
    await fastify.redis.set(outKey(channelId, userId), hour ? 'hour' : '1', 'PX', hour ? Math.max(STRIKE_OUT_MS, leftMs) : STRIKE_OUT_MS)
    // Told first, so the app reads the removal that follows as this rather than lost access
    await tell(true, hour)
    await service.removeParticipant(channelId, userId).catch(() => {})
    await voiceLeft(fastify, { channelId, userId })
    return
  }
  fastify.log.warn({ channelId, userId, source, why, ...detail }, `${what} was taken down`)
  // The sweep leaves their grants alone while the source is held off
  await fastify.redis.set(disguisedHoldKey(channelId, userId), '1', 'PX', 2500)
  await service.mutePublishedTrack(channelId, userId, trackSid, true).catch(() => {})
  // The camera or screen place it would use goes back: turning it on again asks for one, as any camera does; a
  // microphone's place to talk goes to the line (sound sent past the step, K11)
  if (source === TrackSource.CAMERA) await releaseCamera(fastify, serverId, channelId, userId)
  if (source === TrackSource.SCREEN_SHARE) await releaseScreen(fastify, serverId, channelId, userId)
  if (source === TrackSource.MICROPHONE && why === 'sent') await releaseTalk(fastify, channelId, userId)
  const rightsNow = async () => serverId ? callRights(fastify, await getChannelAccess(fastify.db, userId, channelId), userId) : DM_RIGHTS
  const grants = grantsFor(await rightsNow(), serverId ? await modStateOf(fastify, serverId, userId) : NOT_MODERATED, await heldBy(fastify, serverId, channelId, userId))
  await service.updateParticipant(channelId, userId, { permission: { ...grants, canPublishSources: grants.canPublishSources.filter((s) => s !== source) } }).catch(() => {})
  if (why !== 'audio as video') await tell(false)
  await announceState(fastify, userId)
  if (serverId && (source === TrackSource.CAMERA || source === TrackSource.SCREEN_SHARE)) await announceCapacity(fastify, serverId)
  setTimeout(() => {
    void rightsNow().then((rights) => applyGrants(fastify, serverId, channelId, userId, rights)).catch(() => {})
  }, 2000).unref()
}

/** A moderator's mute set or lifted for someone who isn't in a call now (it holds at their next join): the raid mute's undo (0.9.18). */
export async function setModMuteOutsideCall(fastify: FastifyInstance, serverId: string, userId: string, muted: boolean) {
  const next = { ...(await modStateOf(fastify, serverId, userId)), muted }
  if (moderated(next)) await fastify.redis.hset(modKey(serverId), userId, JSON.stringify(next))
  else await fastify.redis.hdel(modKey(serverId), userId)
}

/** Why someone may not be in a server's call (0.10.0): the token route's refusals that are about the person. */
export type CallAccessRefusal = 'not-found' | 'not-voice' | 'no-permission' | 'timed-out' | 'locked' | 'stage-off'

/**
 * Whether someone may be in a server's call (0.10.0, S14): the token route's checks of the person, made again when
 * LiveKit says they joined and by the sweep: a token kept doesn't run out, since LiveKit hands every connection a fresh
 * ten-minute one as it joins, even one taken out a moment later.
 * A ban, a kick, a lost Join voice, a channel gone private or a timeout then sticks with a token already in hand.
 * Refused: an account deactivated, a demo one or one being erased; no View channels (not-found) or Join voice; a
 * timeout. `arriving` (someone new to the call, and the token route): also a lockdown they joined in, and a stage with
 * nothing on. Someone already in stays for those two: a lockdown's voice mute holds them, and an ended stage keeps
 * its audience. `access` comes back whenever there is some, refused or not, for the token route's other checks.
 */
export async function mayJoinCall(fastify: FastifyInstance, userId: string, channelId: string, opts: { serverId?: string; arriving: boolean }): Promise<{ refusal: CallAccessRefusal | null; access: ChannelAccess | null; lockedIn?: string }> {
  const [who] = await fastify.db.select({ deactivatedAt: user.deactivatedAt, demoAt: user.demoAt, erasingAt: user.erasingAt }).from(user).where(eq(user.id, userId)).limit(1)
  const access = who ? await getChannelAccess(fastify.db, userId, channelId) : null
  const serverId = access?.channel.serverId
  if (!access || !serverId || (opts.serverId && serverId !== opts.serverId) || !can(access, Permissions.VIEW_CHANNEL)) return { refusal: 'not-found', access: null }
  if (!isCallChannel(access.channel.type)) return { refusal: 'not-voice', access }
  if (!who || who.deactivatedAt || who.demoAt || who.erasingAt || !can(access, Permissions.CONNECT_VOICE)) return { refusal: 'no-permission', access }
  if (!skipsTimeouts(access) && (await timedOutIn(fastify, serverId, userId))) return { refusal: 'timed-out', access }
  if (!opts.arriving) return { refusal: null, access }
  const locked = await joinedDuringLockdown(fastify.db, serverId, userId)
  if (locked) return { refusal: 'locked', access, lockedIn: locked.name }
  if (access.channel.type === 'stage' && !can(access, Permissions.MANAGE_STAGE) && !(await isLive(fastify, channelId))) return { refusal: 'stage-off', access }
  return { refusal: null, access }
}

/**
 * Takes someone out of a server's call LiveKit has them in when they may not be in it (mayJoinCall): out of LiveKit's
 * room, and out of the call as this server recorded it if they were. Whether they were taken out.
 */
export async function keepOutOfCall(fastify: FastifyInstance, serverId: string, channelId: string, userId: string, arriving: boolean) {
  const { refusal } = await mayJoinCall(fastify, userId, channelId, { serverId, arriving })
  if (!refusal) return false
  fastify.log.warn({ channelId, userId, refusal }, 'someone in a call they may not be in (a token from before): taken out')
  if ((await fastify.redis.get(joiningKey(userId))) === channelId) await fastify.redis.del(joiningKey(userId))
  await fastify.redis.zrem(arrivingKey(channelId), userId)
  await roomService()?.removeParticipant(channelId, userId).catch(() => {})
  if (await fastify.redis.hexists(channelKey(channelId), userId)) await voiceLeft(fastify, { channelId, userId })
  return true
}

/** LiveKit says someone joined a room. */
export async function voiceJoined(fastify: FastifyInstance, p: { channelId: string; userId: string; sid: string; joinedAt: string; permission?: { canPublishSources: number[]; canSubscribe: boolean } }) {
  const channel = await voiceChannel(fastify, p.channelId)
  if (!channel) return
  // Taken out a moment ago for video past the call's limits (0.10.0, K7): not back in on a kept token for a minute, and
  // told why again (the app shows the same end)
  if (await outForVideo(fastify, p.channelId, p.userId)) {
    fastify.log.warn({ channelId: p.channelId, userId: p.userId }, 'back within a minute of being taken out for video past the call\'s limits: taken out again')
    const said: VoiceVideoLimit = { channelId: p.channelId, serverId: channel.serverId, source: 'camera', out: true, ...((await outForHow(fastify, p.channelId, p.userId)) === 'hour' && { hour: true as const }), step: { label: '' } }
    fastify.io.to(userRoom(p.userId)).emit(SocketEvents.VOICE_VIDEO_LIMIT, said)
    if ((await fastify.redis.get(joiningKey(p.userId))) === p.channelId) await fastify.redis.del(joiningKey(p.userId))
    await roomService()?.removeParticipant(p.channelId, p.userId).catch(() => {})
    if (await fastify.redis.hexists(channelKey(p.channelId), p.userId)) await voiceLeft(fastify, { channelId: p.channelId, userId: p.userId })
    return
  }
  // A conversation's room takes only its people (0.9.18): a token kept after leaving a group, or a block, is turned away
  if (!channel.serverId && dmHooks && !(await dmHooks.allowed(fastify, p.channelId, p.userId))) {
    await roomService()?.removeParticipant(p.channelId, p.userId).catch(() => {})
    return
  }
  // New to this call, rather than a second connection of someone in it (slice 7b)
  const arriving = !(await fastify.redis.hexists(channelKey(p.channelId), p.userId))
  // A server's call takes only who may be in it now (0.10.0): the token route's checks again, so a token kept from
  // before a ban, a kick, a lost Join voice or a timeout doesn't get them back in
  if (channel.serverId && (await keepOutOfCall(fastify, channel.serverId, p.channelId, p.userId, arriving))) return
  // People in one call (slice 7b): someone new reaching a call already at its number (a token kept from before, the
  // number lowered since) is taken out at once and told why, before anything of the call they were in changes
  if (channel.serverId && arriving) {
    const cap = await callPeopleCapOf(fastify, channel)
    if (cap && (await fastify.redis.eval(ADMIT, 3, channelKey(p.channelId), arrivingKey(p.channelId), triesKey(p.channelId), p.userId, JSON.stringify({ sid: p.sid, joinedAt: p.joinedAt }), String(cap.limit), String(Date.now()), String(ARRIVING_COUNTED))) === 1) {
      fastify.log.info({ channelId: p.channelId, userId: p.userId, limit: cap.limit }, 'a call at its number of people: taken out at the join')
      const full: VoiceFull = { channelId: p.channelId, limit: cap.limit }
      fastify.io.to(userRoom(p.userId)).emit(SocketEvents.VOICE_FULL, full)
      if ((await fastify.redis.get(joiningKey(p.userId))) === p.channelId) await fastify.redis.del(joiningKey(p.userId))
      await roomService()?.removeParticipant(p.channelId, p.userId).catch(() => {})
      return
    }
  }
  const previous = await currentChannelOf(fastify, p.userId)
  if (previous && previous !== p.channelId) {
    // One call at a time: take them out of the other one.
    const old = await fastify.redis.hget(channelKey(previous), p.userId)
    if (old) await voiceLeft(fastify, { channelId: previous, userId: p.userId, sid: (JSON.parse(old) as Entry).sid })
    await roomService()?.removeParticipant(previous, p.userId).catch(() => {})
  }
  // Joining again within a call (the same person, a new connection) with more than they may have now: a token kept
  // from before a mute or a full channel. Out at once, rather than a moment of sound (0.9.18, part seven)
  if (channel.serverId && p.permission && !arriving) {
    const rights = await callRights(fastify, await getChannelAccess(fastify.db, p.userId, p.channelId), p.userId)
    const want = grantsFor(rights, await modStateOf(fastify, channel.serverId, p.userId), await heldBy(fastify, channel.serverId, p.channelId, p.userId))
    const extra = (p.permission.canPublishSources ?? []).some((src) => !want.canPublishSources.includes(src)) || (p.permission.canSubscribe && !want.canSubscribe)
    if (extra) {
      fastify.log.warn({ channelId: p.channelId, userId: p.userId }, 'a rejoin with more than it may have now: taken out of the call')
      await roomService()?.removeParticipant(p.channelId, p.userId).catch(() => {})
      await voiceLeft(fastify, { channelId: p.channelId, userId: p.userId })
      return
    }
  }
  // Someone new to this call (not a second connection of someone in it): held out at once when they'd join held out
  // (slice 7b), before the first grants below; and the way in they asked for is over
  if (channel.serverId && arriving) await talkArriving(fastify, p.channelId, p.userId)
  const entry: Entry = { sid: p.sid, joinedAt: p.joinedAt }
  const multi = fastify.redis.multi()
    .hset(channelKey(p.channelId), p.userId, JSON.stringify(entry)).set(userKey(p.userId), p.channelId)
    .sadd(ALL_PEOPLE, p.userId)
  // A call in a DM or a group counts in the instance's call sizes only
  if (channel.serverId) multi.sadd(peopleKey(channel.serverId), p.userId)
  await multi.exec()
  // The steps noted at their token last while they're in the call (0.10.0, K7: a day-long call keeps its join's step)
  await holdStep(fastify, p.channelId, p.userId)
  // Back with a camera or a screen share (a full reconnect after the dropped connection's leave gave their places up):
  // the places are taken again where they may have them now, before the grants below (0.9.18)
  const sources = p.permission?.canPublishSources ?? []
  const rights = channel.serverId ? await callRights(fastify, await getChannelAccess(fastify.db, p.userId, p.channelId), p.userId) : DM_RIGHTS
  if (sources.includes(TrackSource.CAMERA) || sources.includes(TrackSource.SCREEN_SHARE)) await retakePlaces(fastify, channel.serverId, p.channelId, p.userId, sources, rights)
  // Their grants as they are now, at once, whatever the token they joined with said (and again below, once the raid's
  // mute and the places have had their say)
  if (channel.serverId) await applyGrants(fastify, channel.serverId, p.channelId, p.userId, rights)
  // While a raid alert's voice mute holds, someone who joined in its hour is muted as they come in (0.9.18, part seven)
  if (channel.serverId) await raidMuteOnJoin(fastify, channel.serverId, p.channelId, p.userId)
  await announce(fastify, SocketEvents.VOICE_JOIN, await describe(fastify, channel.serverId, p.channelId, p.userId, p.joinedAt))
  // The bus (0.9.19): someone new to a server's call (not a second connection of someone in it)
  if (arriving) void tellTookPart('call.joined', fastify.db, p.userId, channel.serverId, p.channelId)
  if (channel.serverId) await announceCapacity(fastify, channel.serverId)
  else await dmHooks?.joined(fastify, p.channelId, p.userId)
  // People talking at once and the new-member wait (0.9.18, part seven); a raid alert's count of who is in voice
  if (channel.serverId) {
    await talkJoined(fastify, channel.serverId, p.channelId, p.userId)
    await raidVoiceChanged(fastify, channel.serverId)
    // Their grants as they are now, whatever the token they joined with said: LiveKit renews a token at every join, and a
    // moderator's mute, a raid's or a full channel may have come since it was made (the sweep checks again)
    await applyGrants(fastify, channel.serverId, p.channelId, p.userId, await callRights(fastify, await getChannelAccess(fastify.db, p.userId, p.channelId), p.userId))
  }
}

/**
 * LiveKit says someone left a room. Ignored when it's about an older
 * connection than the one recorded (a quick rejoin can overtake it).
 */
export async function voiceLeft(fastify: FastifyInstance, p: { channelId: string; userId: string; sid?: string; serverId?: string; dropped?: boolean }) {
  const raw = await fastify.redis.hget(channelKey(p.channelId), p.userId)
  if (!raw) return
  const entry = JSON.parse(raw) as Entry
  if (p.sid && entry.sid !== p.sid) return
  const channel = p.serverId ? null : await voiceChannel(fastify, p.channelId)
  const serverId = p.serverId ?? channel?.serverId ?? null
  // A share's name and sound, kept a moment for a reconnect that takes its place back (retakePlaces)
  const said = await fastify.redis.hget(SCREEN_INFO_KEY, p.userId)
  if (said && (await fastify.redis.sismember(screenKey(p.channelId), p.userId))) await fastify.redis.set(keptScreenInfoKey(p.userId), said, 'EX', 120)
  // Whoever was watching their share isn't, and they're watching nobody's.
  await nobodyWatches(fastify, p.channelId, p.userId)
  await setWatching(fastify, p.userId, null, p.channelId)
  const multi = fastify.redis.multi().hdel(channelKey(p.channelId), p.userId).hdel(MEDIA_KEY, p.userId).hdel(SCREEN_INFO_KEY, p.userId).srem(screenKey(p.channelId), p.userId)
    .srem(ALL_PEOPLE, p.userId).srem(ALL_CAMERAS, p.userId).srem(ALL_SCREENS, p.userId)
  if (serverId) multi.srem(peopleKey(serverId), p.userId).srem(cameraKey(serverId), p.userId).srem(serverScreenKey(serverId), p.userId)
  await multi.exec()
  if ((await currentChannelOf(fastify, p.userId)) === p.channelId) await fastify.redis.del(userKey(p.userId))
  // Their step note is kept a day from here, for a token LiveKit kept (0.10.0, K7)
  await letGoStep(fastify, p.channelId, p.userId)
  await announce(fastify, SocketEvents.VOICE_LEAVE, participant(p.userId, p.channelId, entry.joinedAt, NOT_MUTED, NOT_MODERATED, NO_MEDIA))
  if (serverId) await announceCapacity(fastify, serverId)
  // A place to talk they held goes to the line (0.9.18, part seven), and they're out of the line
  if (serverId) {
    await talkLeft(fastify, p.channelId, p.userId)
    await raidVoiceChanged(fastify, serverId)
  }
  // The last one out: its invitations end (3.13).
  const empty = (await fastify.redis.hlen(channelKey(p.channelId))) === 0
  if (empty) await endInvites(fastify, p.channelId)
  // A call in a DM or a group: ringing and the call's line (lib/dmCalls.ts)
  if (channel && !channel.serverId) await dmHooks?.left(fastify, p.channelId, p.userId, empty, !!p.dropped)
  // A stage (0.9.11): off it and out of the queue; with nobody left in the call, it's over.
  if (await isLive(fastify, p.channelId)) {
    const changed = await stageLeft(fastify, p.channelId, p.userId)
    if (empty) await endStage(fastify, p.channelId)
    if (changed || empty) await announceStage(fastify, { id: p.channelId, serverId })
  }
}

/** A room closed: nobody is left in it. Whoever the server still had in it went without a word: dropped. */
export async function roomClosed(fastify: FastifyInstance, channelId: string) {
  for (const userId of Object.keys(await fastify.redis.hgetall(channelKey(channelId)))) await voiceLeft(fastify, { channelId, userId, dropped: true })
  await endInvites(fastify, channelId)
}

/**
 * Invitations to a channel's call end when it empties (or the channel is
 * deleted), for good: the card says so, even if people come back later.
 */
export async function endInvites(fastify: FastifyInstance, channelId: string) {
  tellInvitesEnded(fastify, channelId, await endInvitesIn(fastify.db, channelId))
}
/** The same in a transaction (a channel's deletion, which ends them with the row), to be told once it has committed */
export type InvitesEnded = { endedAt: Date; people: Set<string> }
export async function endInvitesIn(db: Pick<FastifyInstance['db'], 'update'>, channelId: string): Promise<InvitesEnded> {
  const endedAt = new Date()
  const ended = await db
    .update(voiceInvites)
    .set({ endedAt })
    .where(and(eq(voiceInvites.channelId, channelId), isNull(voiceInvites.endedAt)))
    .returning({ inviterId: voiceInvites.inviterId, inviteeId: voiceInvites.inviteeId })
  return { endedAt, people: new Set(ended.flatMap((i) => [i.inviterId, i.inviteeId]).filter((id): id is string => !!id)) }
}
export function tellInvitesEnded(fastify: FastifyInstance, channelId: string, { endedAt, people }: InvitesEnded) {
  for (const userId of people) fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_INVITES_ENDED, { channelId, endedAt: endedAt.toISOString() })
}

/**
 * Takes someone out of a call and tells them why (3.12): a moderator
 * disconnected them, or they can't be in that channel any more.
 */
export async function removeFromCall(fastify: FastifyInstance, channelId: string, userId: string, why: VoiceModerated) {
  await roomService()?.removeParticipant(channelId, userId).catch(() => {})
  await voiceLeft(fastify, { channelId, userId })
  fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_MODERATED, why)
}

/** Ends someone's call, wherever it is (deactivated, or deleted). */
export async function endCallOf(fastify: FastifyInstance, userId: string) {
  const channelId = await currentChannelOf(fastify, userId)
  const channel = channelId ? await voiceChannel(fastify, channelId) : null
  if (!channelId || !channel) return
  // A call in a DM or a group: out of the room, and the others carry on (or it ends, the last one gone)
  if (!channel.serverId) {
    await roomService()?.removeParticipant(channelId, userId).catch(() => {})
    await voiceLeft(fastify, { channelId, userId })
    return
  }
  await removeFromCall(fastify, channelId, userId, { action: 'removed', serverId: channel.serverId, channelId, channelName: channel.name, by: null })
}

/**
 * Someone's access changed (roles, a kick or ban, a channel going private):
 * everyone in the server's calls who can no longer see the channel or join
 * voice leaves it at once, and Speak is applied either way.
 */
export async function reviewVoiceAccess(fastify: FastifyInstance, serverId: string) {
  if (!config.VOICE) return
  const voice = await fastify.db
    .select({ id: channels.id, name: channels.name })
    .from(channels)
    .where(and(eq(channels.serverId, serverId), inArray(channels.type, CALL_TYPES)))
  for (const channel of voice) {
    for (const userId of Object.keys(await fastify.redis.hgetall(channelKey(channel.id)))) {
      const access = await getChannelAccess(fastify.db, userId, channel.id)
      if (!access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.CONNECT_VOICE)) {
        await removeFromCall(fastify, channel.id, userId, { action: 'removed', serverId, channelId: channel.id, channelName: channel.name, by: null })
      } else {
        // Losing Video stops a camera and a screen share, and gives the places back.
        if (!can(access, Permissions.VIDEO)) {
          await fastify.redis.multi().srem(screenKey(channel.id), userId).srem(serverScreenKey(serverId), userId).srem(ALL_SCREENS, userId)
            .srem(cameraKey(serverId), userId).srem(ALL_CAMERAS, userId).exec()
        }
        // Who is never held in the line to talk may have changed (Mute members, a channel's moderators)
        await talkAccessChanged(fastify, channel.id, userId, access)
        await applyGrants(fastify, serverId, channel.id, userId, await callRights(fastify, access, userId))
      }
    }
    if (await fastify.redis.hlen(channelKey(channel.id))) await settle(fastify, channel.id)
  }
  await announceCapacity(fastify, serverId)
}

/**
 * A voice channel was deleted: forget who was in it and close its room,
 * which disconnects everyone (their clients drop the channel when told it's
 * gone, so no leave events).
 */
export async function voiceChannelDeleted(fastify: FastifyInstance, channelId: string, serverId: string) {
  const inIt = Object.keys(await fastify.redis.hgetall(channelKey(channelId)))
  const multi = fastify.redis.multi().del(channelKey(channelId)).del(screenKey(channelId)).del(watchKey(channelId))
  if (inIt.length) {
    multi.hdel(MEDIA_KEY, ...inIt).hdel(SCREEN_INFO_KEY, ...inIt)
    for (const key of [peopleKey(serverId), ALL_PEOPLE, cameraKey(serverId), ALL_CAMERAS, serverScreenKey(serverId), ALL_SCREENS]) multi.srem(key, ...inIt)
  }
  for (const userId of inIt) multi.eval(`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`, 1, userKey(userId), channelId)
  await multi.exec()
  // A stage's own state goes with it (0.9.11), and a voice channel's line to talk (0.9.18)
  await endStage(fastify, channelId)
  await talkChannelGone(fastify, channelId)
  await roomService()?.deleteRoom(channelId).catch(() => {})
  // The video meter is no longer sent to it (0.10.0 K11, fix 1 N1): else a token kept would make LiveKit build the room
  await forgetMeterRoom(fastify, channelId).catch(() => {})
  if (inIt.length) await announceCapacity(fastify, serverId)
}

/**
 * Who is in each of these voice channels of a server (the caller has
 * already filtered them to the ones this person can see).
 */
/**
 * The voice channels and stages of a server that someone sees, as its channel list shows them: each by its own
 * permissions (0.10.0: View channel isn't asked server-wide first), and not an age-restricted one before they've said
 * they're 18 or older. Who is in them is theirs to see.
 */
export async function callChannelsSeen(fastify: FastifyInstance, access: ServerAccess, userId: string, serverId: string) {
  return callChannelsSeenIn(fastify, new Map([[serverId, access]]), userId)
}

/** The same in several servers at once, in one query (0.9.14, Home's Live now), each with its server. */
export async function callChannelsSeenIn(fastify: FastifyInstance, accesses: Map<string, ServerAccess>, userId: string) {
  if (!accesses.size) return []
  return fastify.db
    .select({ id: channels.id, serverId: channels.serverId, name: channels.name, type: channels.type })
    .from(channels)
    .where(and(visibleChannelsInSql(accesses, userId), ageOpenSql(userId), inArray(channels.type, ['voice', 'stage'])))
}

/** The channels among these that have someone in their call: one round trip. */
export async function channelsInCall(fastify: FastifyInstance, channelIds: string[]): Promise<string[]> {
  if (!channelIds.length) return []
  const sizes = await fastify.redis.pipeline(channelIds.map((id) => ['hlen', channelKey(id)])).exec()
  return channelIds.filter((_, i) => Number(sizes?.[i]?.[1] ?? 0) > 0)
}

export async function voiceStateOf(fastify: FastifyInstance, serverId: string, channelIds: string[]) {
  const state: Record<string, VoiceParticipant[]> = {}
  for (const id of await channelsInCall(fastify, channelIds)) {
    const inIt = await participantsIn(fastify, id, serverId)
    if (inIt.length) state[id] = inIt
  }
  return state
}

/**
 * Rebuilds the state from LiveKit's rooms: webhooks sent while this server
 * was down are lost. Leaves the state alone if LiveKit can't be reached.
 */
export async function syncVoiceState(fastify: FastifyInstance) {
  const service = roomService()
  const found: { channelId: string; serverId: string | null; userId: string; entry: Entry; media: Media }[] = []
  if (service) {
    const open = await service.listRooms()
    const ids = open.map((r) => r.name).filter((n) => /^[0-9a-f-]{36}$/.test(n))
    // Calls in DMs and groups too (0.9.18), which have no server
    const known = ids.length
      ? await fastify.db.select({ id: channels.id, serverId: channels.serverId }).from(channels)
        .where(and(inArray(channels.id, ids), or(inArray(channels.type, CALL_TYPES), isNull(channels.serverId))))
      : []
    for (const channel of known) {
      for (const p of withoutMeter(await service.listParticipants(channel.id))) {
        const has = (source: TrackSource) => p.tracks.some((t) => t.source === source)
        found.push({
          channelId: channel.id, serverId: channel.serverId, userId: p.identity,
          entry: { sid: p.sid, joinedAt: new Date(Number(p.joinedAtMs || p.joinedAt * 1000n)).toISOString() },
          media: { camera: has(TrackSource.CAMERA), screen: has(TrackSource.SCREEN_SHARE) },
        })
      }
    }
  }
  const stale: string[] = []
  let cursor = '0'
  do {
    const [next, keys] = await fastify.redis.scan(cursor, 'MATCH', 'voice:*', 'COUNT', 200)
    stale.push(...keys)
    cursor = next
  } while (cursor !== '0')
  const multi = fastify.redis.multi()
  if (stale.length) multi.del(...stale)
  for (const f of found) {
    multi.hset(channelKey(f.channelId), f.userId, JSON.stringify(f.entry)).set(userKey(f.userId), f.channelId).sadd(ALL_PEOPLE, f.userId)
    if (f.serverId) multi.sadd(peopleKey(f.serverId), f.userId)
    if (f.media.camera || f.media.screen) multi.hset(MEDIA_KEY, f.userId, JSON.stringify(f.media))
    // Whoever is sharing or has a camera on now keeps their place.
    if (f.media.screen) multi.sadd(screenKey(f.channelId), f.userId).sadd(ALL_SCREENS, f.userId)
    if (f.media.screen && f.serverId) multi.sadd(serverScreenKey(f.serverId), f.userId)
    if (f.media.camera) multi.sadd(f.serverId ? cameraKey(f.serverId) : ALL_CAMERAS, f.userId).sadd(ALL_CAMERAS, f.userId)
  }
  await multi.exec()
  // Step notes held for calls nobody is in any more (0.10.0, K7: a leave this server never heard) go back to a day
  const inCall = new Set(found.map((f) => `voicestep:${f.channelId}:${f.userId}`))
  cursor = '0'
  do {
    const [next, keys] = await fastify.redis.scan(cursor, 'MATCH', 'voicestep:*', 'COUNT', 200)
    for (const key of keys) if (!inCall.has(key) && (await fastify.redis.ttl(key)) === -1) await fastify.redis.expire(key, STEP_KEPT_S)
    cursor = next
  } while (cursor !== '0')
  for (const f of found) await holdStep(fastify, f.channelId, f.userId)
  // Invitations to calls that emptied while this server was down.
  const live = new Set(found.map((f) => f.channelId))
  const open = await fastify.db.selectDistinct({ channelId: voiceInvites.channelId }).from(voiceInvites).where(isNull(voiceInvites.endedAt))
  for (const { channelId } of open) if (channelId && !live.has(channelId)) await endInvites(fastify, channelId)
  // The places to talk, from LiveKit's view of who has an unmuted microphone (0.9.18, part seven)
  await rebuildTalk(fastify, found)
  return found.length
}
