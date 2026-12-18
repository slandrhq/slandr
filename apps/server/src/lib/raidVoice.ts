import type { FastifyInstance } from 'fastify'
import { and, eq, gte, inArray } from 'drizzle-orm'
import { SocketEvents, type RaidAlert, type RaidVoicePerson, type VoiceModerated } from '@slandr/shared'
import { channels, serverMembers, servers, user } from '../db/index.js'
import { avatarOf } from './avatar.js'
import { auditServer } from './audit.js'
import { getServerAccess, outranks, type ServerAccess } from './access.js'
import { userRoom } from '../socket/handlers/presence.js'
import { currentChannelOf, modStateOf, setModState, setModMuteOutsideCall } from './voice.js'
import { announceSafety } from './raids.js'

/**
 * Voice in a raid's answer (0.9.18, part seven). While a raid alert is up, its moderators may mute everyone who joined
 * the server in the last hour and is in its calls: a server mute, as a moderator's (the red mark, "Muted by a
 * moderator"), in every voice channel and stage of the server, undone the same way. While the alert stays up, anyone
 * else who joined in that hour is muted as they come into voice, so leaving and coming back doesn't undo it. It is
 * one audit entry naming them, and "Unmute them" on the alert undoes it while the alert is up; after, each is unmuted
 * one at a time like any moderator's mute. It exists only during a raid.
 */

const HOUR = 60 * 60 * 1000
const muteKey = (serverId: string) => `raidmute:${serverId}`
interface RaidMute { at: number; since: number; byId: string; byName: string; userIds: string[] }

async function muteOf(fastify: FastifyInstance, serverId: string): Promise<RaidMute | null> {
  const raw = await fastify.redis.get(muteKey(serverId))
  if (!raw) return null
  try { return JSON.parse(raw) as RaidMute } catch { return null }
}

const alertUp = async (fastify: FastifyInstance, serverId: string) =>
  !!(await fastify.db.select({ raidAt: servers.raidAt }).from(servers).where(eq(servers.id, serverId)).limit(1))[0]?.raidAt

/** The alert went (not a raid, the lockdown lifted, a day passed): its mute stops catching newcomers. */
export async function clearRaidMute(fastify: FastifyInstance, serverId: string) {
  await fastify.redis.del(muteKey(serverId))
}

/** Who is in each of a server's calls now: user id -> channel. */
async function inServerCalls(fastify: FastifyInstance, serverId: string) {
  const rooms = await fastify.db.select({ id: channels.id, name: channels.name }).from(channels).where(and(eq(channels.serverId, serverId), inArray(channels.type, ['voice', 'stage'])))
  const where = new Map<string, { channelId: string; channelName: string }>()
  for (const room of rooms) for (const userId of await fastify.redis.hkeys(`voice:channel:${room.id}`)) where.set(userId, { channelId: room.id, channelName: room.name })
  return where
}

/** Members who joined since `since` (the last hour) and are in the server's calls now, with where and how. */
export async function raidVoicePeople(fastify: FastifyInstance, serverId: string, since = Date.now() - HOUR): Promise<RaidVoicePerson[]> {
  const where = await inServerCalls(fastify, serverId)
  if (!where.size) return []
  const rows = await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user), joinedAt: serverMembers.joinedAt })
    .from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId))
    .where(and(eq(serverMembers.serverId, serverId), gte(serverMembers.joinedAt, new Date(since)), eq(user.isBot, false), inArray(serverMembers.userId, [...where.keys()])))
    .orderBy(serverMembers.joinedAt)
  const out: RaidVoicePerson[] = []
  for (const r of rows) {
    const at = where.get(r.id)!
    const mod = await modStateOf(fastify, serverId, r.id)
    const talking = (await fastify.redis.zscore(`voice:talk:${at.channelId}`, r.id)) !== null
    const inLine = (await fastify.redis.zscore(`voiceline:${at.channelId}`, r.id)) !== null
    out.push({ ...r, joinedAt: r.joinedAt.toISOString(), ...at, state: mod.muted || mod.deafened ? 'muted' : talking ? 'talking' : inLine ? 'line' : 'listening' })
  }
  return out
}

/** Whether a moderator may mute this person: never the Principal, nor anyone at or above their rank. */
async function mayMute(fastify: FastifyInstance, actor: ServerAccess, serverId: string, userId: string) {
  const theirs = await getServerAccess(fastify.db, userId, serverId)
  if (!theirs || theirs.isOwner) return false
  return outranks(actor, theirs.rank)
}

/**
 * Mute everyone who joined in the last hour and is in voice. 'no-alert' when no alert is up; else who was muted (those
 * the moderator can't act on, and anyone muted already, are left as they are).
 */
export async function muteRaidJoiners(fastify: FastifyInstance, serverId: string, actor: { id: string; name: string; access: ServerAccess }) {
  if (!(await alertUp(fastify, serverId))) return 'no-alert' as const
  const since = Date.now() - HOUR
  const people = await raidVoicePeople(fastify, serverId, since)
  const muted: RaidVoicePerson[] = []
  for (const p of people) {
    if (p.id === actor.id || p.state === 'muted' || !(await mayMute(fastify, actor.access, serverId, p.id))) continue
    await setModState(fastify, serverId, p.channelId, p.id, { muted: true })
    const why: VoiceModerated = { action: 'mute', serverId, channelId: p.channelId, channelName: p.channelName, by: { id: actor.id, name: actor.name } }
    fastify.io.to(userRoom(p.id)).emit(SocketEvents.VOICE_MODERATED, why)
    muted.push(p)
  }
  const before = await muteOf(fastify, serverId)
  const state: RaidMute = { at: Date.now(), since, byId: actor.id, byName: actor.name, userIds: [...new Set([...(before?.userIds ?? []), ...muted.map((p) => p.id)])] }
  await fastify.redis.set(muteKey(serverId), JSON.stringify(state), 'EX', 24 * 60 * 60)
  await auditServer(fastify.db, { actorId: actor.id, serverId, category: 'moderation', action: 'voice.raid-mute', details: { count: muted.length, names: muted.map((p) => p.name) } })
  await announceSafety(fastify, serverId)
  return muted
}

/** "Unmute them": while the alert is up, everyone its mute muted (and still muted) is unmuted, and it stops catching newcomers. */
export async function unmuteRaidJoiners(fastify: FastifyInstance, serverId: string, actor: { id: string; name: string }) {
  const state = await muteOf(fastify, serverId)
  if (!state) return 'none' as const
  const unmuted: string[] = []
  for (const userId of state.userIds) {
    if (!(await modStateOf(fastify, serverId, userId)).muted) continue
    const channelId = await currentChannelOf(fastify, userId)
    const [c] = channelId ? await fastify.db.select({ serverId: channels.serverId, name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1) : []
    if (channelId && c?.serverId === serverId) {
      await setModState(fastify, serverId, channelId, userId, { muted: false })
      const why: VoiceModerated = { action: 'unmute', serverId, channelId, channelName: c.name, by: { id: actor.id, name: actor.name } }
      fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_MODERATED, why)
    } else {
      await setModMuteOutsideCall(fastify, serverId, userId, false)
    }
    unmuted.push(userId)
  }
  await clearRaidMute(fastify, serverId)
  const names = unmuted.length ? (await fastify.db.select({ name: user.name }).from(user).where(inArray(user.id, unmuted))).map((u) => u.name) : []
  await auditServer(fastify.db, { actorId: actor.id, serverId, category: 'moderation', action: 'voice.raid-unmute', details: { count: unmuted.length, names } })
  await announceSafety(fastify, serverId)
  return unmuted
}

/**
 * Someone came into voice while the alert's mute holds: muted as they join if they joined the server in its hour
 * (or since), by whoever pressed it.
 */
export async function raidMuteOnJoin(fastify: FastifyInstance, serverId: string, channelId: string, userId: string) {
  const state = await muteOf(fastify, serverId)
  if (!state) return
  if (!(await alertUp(fastify, serverId))) {
    await clearRaidMute(fastify, serverId)
    return
  }
  const [m] = await fastify.db.select({ joinedAt: serverMembers.joinedAt, isBot: user.isBot, ownerId: servers.ownerId, channelName: channels.name })
    .from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId)).innerJoin(servers, eq(servers.id, serverMembers.serverId)).innerJoin(channels, eq(channels.id, channelId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  if (!m || m.isBot || m.ownerId === userId || m.joinedAt.getTime() < state.since) return
  const actor = await getServerAccess(fastify.db, state.byId, serverId)
  if (!actor || !(await mayMute(fastify, actor, serverId, userId))) return
  if ((await modStateOf(fastify, serverId, userId)).muted) return
  await setModState(fastify, serverId, channelId, userId, { muted: true })
  const why: VoiceModerated = { action: 'mute', serverId, channelId, channelName: m.channelName, by: { id: state.byId, name: state.byName } }
  fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_MODERATED, why)
  if (!state.userIds.includes(userId)) {
    state.userIds.push(userId)
    await fastify.redis.set(muteKey(serverId), JSON.stringify(state), 'KEEPTTL')
  }
}

/**
 * Someone asking to join a call while the alert's mute holds: muted before their token is made, if they joined in its
 * hour (or since), so the token carries no microphone from the start; told as they'd be told joining.
 */
export async function raidMuteBeforeJoin(fastify: FastifyInstance, serverId: string, channelId: string, channelName: string, userId: string) {
  const state = await muteOf(fastify, serverId)
  if (!state) return
  if (!(await alertUp(fastify, serverId))) { await clearRaidMute(fastify, serverId); return }
  const [m] = await fastify.db.select({ joinedAt: serverMembers.joinedAt, isBot: user.isBot, ownerId: servers.ownerId })
    .from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId)).innerJoin(servers, eq(servers.id, serverMembers.serverId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  if (!m || m.isBot || m.ownerId === userId || m.joinedAt.getTime() < state.since) return
  const actor = await getServerAccess(fastify.db, state.byId, serverId)
  if (!actor || !(await mayMute(fastify, actor, serverId, userId)) || (await modStateOf(fastify, serverId, userId)).muted) return
  await setModMuteOutsideCall(fastify, serverId, userId, true)
  const why: VoiceModerated = { action: 'mute', serverId, channelId, channelName, by: { id: state.byId, name: state.byName } }
  fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_MODERATED, why)
  if (!state.userIds.includes(userId)) {
    state.userIds.push(userId)
    await fastify.redis.set(muteKey(serverId), JSON.stringify(state), 'KEEPTTL')
  }
  await announceSafety(fastify, serverId)
}

/** The alert, with how many who joined in the last hour are in voice now and its mute while it holds. */
export async function raidAlertFor(fastify: FastifyInstance, serverId: string, alert: RaidAlert | null): Promise<RaidAlert | null> {
  if (!alert) return null
  const [people, state] = await Promise.all([raidVoicePeople(fastify, serverId), muteOf(fastify, serverId)])
  return { ...alert, inVoice: people.length, voiceMute: state ? { by: state.byName, count: state.userIds.length, at: new Date(state.at).toISOString() } : null }
}

// The alert's count of who is in voice, told again a moment after joins and leaves settle (one burst, one message)
const told = new Map<string, ReturnType<typeof setTimeout>>()
export async function raidVoiceChanged(fastify: FastifyInstance, serverId: string) {
  if (told.has(serverId) || !(await alertUp(fastify, serverId))) return
  told.set(serverId, setTimeout(() => {
    told.delete(serverId)
    void announceSafety(fastify, serverId).catch((err) => fastify.log.error({ err }, 'telling a raid alert who is in voice failed'))
  }, 1000).unref())
}

/** Whether the alert's mute holds, for Home's Waiting for moderators: how many it muted, or null. */
export async function raidMuteCount(fastify: FastifyInstance, serverId: string) {
  return (await muteOf(fastify, serverId))?.userIds.length ?? null
}
