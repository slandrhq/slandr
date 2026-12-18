import type { FastifyInstance } from 'fastify'
import { SocketEvents, type StageState } from '@slandr/shared'
import { channelAudience } from './channelEvents.js'

/**
 * Stage rooms (0.9.11): a voice channel with an audience. While a stage is
 * live it has a topic, the people on stage (heard by everyone) and the
 * hands raised in its audience, oldest first. Everyone else in the call
 * listens: the join token and LiveKit's permissions keep them from
 * publishing (lib/voice, callRights).
 *
 * All of it is live state, in Redis like the rest of a call: a stage that
 * isn't live has none.
 */
const stageKey = (channelId: string) => `stage:${channelId}`
const speakersKey = (channelId: string) => `stage:speakers:${channelId}`
const handsKey = (channelId: string) => `stage:hands:${channelId}`

export const NOT_LIVE: StageState = { live: false, topic: '', startedAt: null, startedBy: null, eventId: null, speakers: [], hands: [] }

export async function stageOf(fastify: FastifyInstance, channelId: string): Promise<StageState> {
  const [info, speakers, hands] = await Promise.all([
    fastify.redis.hgetall(stageKey(channelId)), fastify.redis.smembers(speakersKey(channelId)), fastify.redis.zrange(handsKey(channelId), 0, -1),
  ])
  if (!info.startedAt) return NOT_LIVE
  return { live: true, topic: info.topic ?? '', startedAt: info.startedAt, startedBy: info.startedBy || null, eventId: info.eventId || null, speakers, hands }
}

/** Each of these channels' stage, for the ones that are live. */
export async function stagesOf(fastify: FastifyInstance, channelIds: string[]): Promise<Record<string, StageState>> {
  const out: Record<string, StageState> = {}
  if (!channelIds.length) return out
  // Which are live, in one round trip; only those are read whole
  const live = await fastify.redis.pipeline(channelIds.map((id) => ['hexists', stageKey(id), 'startedAt'])).exec()
  for (const id of channelIds.filter((_, i) => live?.[i]?.[1] === 1)) {
    const stage = await stageOf(fastify, id)
    if (stage.live) out[id] = stage
  }
  return out
}

export const isLive = async (fastify: FastifyInstance, channelId: string) => (await fastify.redis.hexists(stageKey(channelId), 'startedAt')) === 1
/** How many are on a stage now (0.9.18, slice 7b: what its audience has room for depends on it). */
export const speakerCount = (fastify: FastifyInstance, channelId: string) => fastify.redis.scard(speakersKey(channelId))
export const isSpeaker = async (fastify: FastifyInstance, channelId: string, userId: string) => (await fastify.redis.sismember(speakersKey(channelId), userId)) === 1

/** Everyone who can see the channel (and is let in, if it asks the 18-or-older question) hears what its stage is now: the live mark in the channel list, and the stage itself. */
export async function announceStage(fastify: FastifyInstance, channel: { id: string; serverId: string | null }) {
  const stage = await stageOf(fastify, channel.id)
  fastify.io.to(await channelAudience(fastify, channel, { ageGated: true })).emit(SocketEvents.STAGE_UPDATED, { serverId: channel.serverId, channelId: channel.id, stage })
  return stage
}

/** Go live with a topic; whoever starts it is on stage. */
export async function startStage(fastify: FastifyInstance, channelId: string, p: { topic: string; userId: string; eventId?: string | null; speakers?: string[] }) {
  await fastify.redis.multi()
    .del(speakersKey(channelId), handsKey(channelId))
    .hset(stageKey(channelId), { topic: p.topic, startedAt: new Date().toISOString(), startedBy: p.userId, eventId: p.eventId ?? '' })
    .sadd(speakersKey(channelId), p.userId, ...(p.speakers ?? []))
    .exec()
}

/** The stage is over: nobody is on it and no hand is up. Who was on stage, so their microphones can be taken back. */
export async function endStage(fastify: FastifyInstance, channelId: string): Promise<string[]> {
  const speakers = await fastify.redis.smembers(speakersKey(channelId))
  await fastify.redis.del(stageKey(channelId), speakersKey(channelId), handsKey(channelId))
  return speakers
}

export const setTopic = (fastify: FastifyInstance, channelId: string, topic: string) => fastify.redis.hset(stageKey(channelId), 'topic', topic)

/** Onto the stage (their hand comes down) or back to the audience. */
export async function setSpeaker(fastify: FastifyInstance, channelId: string, userId: string, on: boolean) {
  if (on) await fastify.redis.multi().sadd(speakersKey(channelId), userId).zrem(handsKey(channelId), userId).exec()
  else await fastify.redis.srem(speakersKey(channelId), userId)
}

/** A hand goes up (keeping its place if it was up already) or comes down. */
export async function setHand(fastify: FastifyInstance, channelId: string, userId: string, up: boolean) {
  if (up) await fastify.redis.zadd(handsKey(channelId), 'NX', Date.now(), userId)
  else await fastify.redis.zrem(handsKey(channelId), userId)
}

/** Someone left the call: off the stage and out of the queue. Whether anything changed. */
export async function stageLeft(fastify: FastifyInstance, channelId: string, userId: string): Promise<boolean> {
  const res = await fastify.redis.multi().srem(speakersKey(channelId), userId).zrem(handsKey(channelId), userId).exec()
  return !!res?.some(([, n]) => Number(n) > 0)
}
