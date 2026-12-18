import type { FastifyPluginAsync } from 'fastify'
import { inArray } from 'drizzle-orm'
import { TrackSource } from 'livekit-server-sdk'
import { z } from 'zod'
import { channels } from '../../db/index.js'
import { callLimitsOf, roomService, struckIn, takeDownTrack } from '../../lib/voice.js'
import { SHARE_CEILING, sentOverStep, soundStepFor, stepFor, type SentMeasure } from '../../lib/videoLimits.js'
import {
  METER_ID, METER_IN_KEY, METER_LAYERS, METER_LIVEKIT_KEY, METER_OVER_KEY, METER_REPORTS_KEY, METER_ROOMS_KEY, METER_SEEN_KEY, SOURCES, firstInAMinute, isMeter, meterModeFor, meterOn, meterOwn, meterRooms, meterSigned,
  meterTokens,
} from '../../lib/meter.js'

/** The meter's requests: JSON, kept as text so the signature is checked over the very bytes sent */
export const METER_CONTENT_TYPE = 'application/vnd.slandr.meter+json'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const room = z.string().regex(UUID)
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const at = z.number().int().min(0).max(8.64e15)
const window = z.object({ start: at, end: at, payload: count, header: count, pkts: count })
const Ask = z.object({
  // The calls it's in now, who publishes in each (for their strikes), and its own identities there (one a layer it holds)
  in: z.array(z.object({ room, who: z.array(z.string().max(128)).max(500), me: z.array(z.string().regex(METER_ID)).max(METER_LAYERS).default([]) })).max(1000),
  // What it measured since its last ask: one 2-s window a track and layer, with the one before it when they follow
  reports: z.array(window.extend({
    room, track: z.string().max(64), who: z.string().max(128), source: z.string().max(32), mime: z.string().max(32), layer: z.string().max(8),
    pkts: count, frames: count, keys: count, w: z.number().int().min(0).max(65535), h: z.number().int().min(0).max(65535),
    prev: window.optional(),
  })).max(5000),
  // Which LiveKit its listeners joined (from LiveKit's answer to a join): Slandr's own or another (k11d-lk)
  livekit: z.enum(['slandr', 'stock']).optional(),
})

/**
 * POST /api/voice/meter (0.10.0, K11): the video meter's one request, every 2 s. Signed with VIDEO_METER_SECRET
 * (lib/meter.ts meterSigned): anything else is 401 and changes nothing. It says which calls it's in and what it
 * measured; the answer is the calls to be in (those LiveKit lists with anything published), with tokens for each it
 * isn't in yet (one a layer it holds, METER_LAYERS) and who there has a strike. Anyone else in its calls with a meter's
 * identity is taken out (lib/meter.ts meterOwn). A track past its step is taken down, or logged and counted
 * (meterModeFor).
 */
const meterRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addContentTypeParser(METER_CONTENT_TYPE, { parseAs: 'string', bodyLimit: 1024 * 1024 }, (_request, body, done) => done(null, body))

  fastify.post('/api/voice/meter', { bodyLimit: 1024 * 1024 }, async (request, reply) => {
    if (!meterOn()) return reply.status(404).send({ error: request.t('Not found') })
    if (typeof request.body !== 'string' || !(await meterSigned(fastify, request.headers, request.body))) {
      return reply.status(401).send({ error: request.t('Unauthorized') })
    }
    let ask: z.infer<typeof Ask>
    try {
      ask = Ask.parse(JSON.parse(request.body))
    } catch {
      return reply.status(400).send({ error: request.t('Invalid request') })
    }
    const r = fastify.redis
    const now = Date.now()
    const watch = new Set(await meterRooms(fastify))
    // No sweep since this server started (or Redis lost it): the calls it's in are kept, not left, until there is one
    if (!(await r.exists(METER_ROOMS_KEY))) for (const x of ask.in) watch.add(x.room)
    await r.multi()
      .set(METER_SEEN_KEY, String(now), 'EX', 86_400)
      .set(METER_IN_KEY, JSON.stringify(ask.in.map((x) => x.room)), 'EX', 10)
      .incrby(METER_REPORTS_KEY, ask.reports.length)
      .exec()
    if (ask.livekit) await r.set(METER_LIVEKIT_KEY, ask.livekit, 'EX', 86_400)

    // What was really sent, judged against each person's step. Only calls it was sent to, only people, only sources
    // with a step; the call's quality read once a call
    const judged = ask.reports.filter((x) => watch.has(x.room) && !isMeter(x.who) && SOURCES[x.source] != null)
    if (judged.length) {
      const calls = new Map((await fastify.db.select({ id: channels.id, serverId: channels.serverId }).from(channels)
        .where(inArray(channels.id, [...new Set(judged.map((x) => x.room))]))).map((c) => [c.id, c.serverId]))
      const quality = new Map<string, Awaited<ReturnType<typeof callLimitsOf>>['video']>()
      for (const x of judged) {
        if (!calls.has(x.room)) continue
        const serverId = calls.get(x.room) ?? null
        if (!quality.has(x.room)) quality.set(x.room, (await callLimitsOf(fastify.db, serverId)).video)
        const q = quality.get(x.room)!
        const source = SOURCES[x.source]
        const sound = source === TrackSource.MICROPHONE || source === TrackSource.SCREEN_SHARE_AUDIO
        const step = sound ? await soundStepFor(fastify, x.room, x.who, source, q) : await stepFor(fastify, x.room, x.who, source, q)
        const follows = x.prev && x.prev.end <= x.start + 50 && x.prev.end >= x.start - 50
        const m: SentMeasure = {
          sound, bytes2: x.payload + x.header, seconds2: (x.end - x.start) / 1000, packets2: x.pkts, width: x.w, height: x.h,
          ...(follows && x.prev && { bytes4: x.prev.payload + x.prev.header + x.payload + x.header, seconds4: (x.end - x.prev.start) / 1000, packets4: x.prev.pkts + x.pkts }),
        }
        const over = sentOverStep(m, step)
        if (!over) continue
        // Only a track LiveKit has in that call, by that person, as that source: a report of anything else is no one's
        const p = await roomService()?.getParticipant(x.room, x.who).catch(() => null)
        if (!p?.tracks.some((t) => t.sid === x.track && t.source === source)) continue
        await r.incr(METER_OVER_KEY)
        const kbps = Math.round((over.bits || m.bytes2 * 8 / Math.max(m.seconds2, 0.001)) / 1000)
        const stepKbps = step ? Math.round(step.bitrate / 1000) : null
        const stepLabel = step ? ('id' in step ? step.id : step.label) : null
        const kind = source === TrackSource.SCREEN_SHARE ? 'screen' : source === TrackSource.SCREEN_SHARE_AUDIO ? 'screen sound' : source === TrackSource.MICROPHONE ? 'microphone' : 'camera'
        const mode = meterModeFor(source)
        // A share under the ceiling (the default for shares): down only past it, or for its size or tiny packets
        const down = mode === 'on' || (mode === 'ceiling' && (over.why !== 'rate' || sentOverStep(m, step, SHARE_CEILING) != null))
        // One line a track and layer a minute, readable as it stands (the hand check on real Safari reads it): who, what,
        // how much, against which step, how many times it
        const line = {
          userId: x.who, kind, kbps, step: stepLabel, stepKbps, times: stepKbps ? Math.round(kbps / stepKbps * 10) / 10 : null, why: over.why,
          width: x.w || null, height: x.h || null, limitKbps: over.limit ? Math.round(over.limit / 1000) : null,
          channelId: x.room, serverId, trackSid: x.track, layer: x.layer || null, codec: x.mime, mode,
        }
        if (down) {
          await takeDownTrack(fastify, x.room, x.who, source, x.track, 'sent', line)
        } else if (await firstInAMinute(fastify, x.track, x.layer)) {
          fastify.log.warn(line, `the video meter: a ${kind} sending ${kbps} kbps past its step (${stepLabel ?? '?'}, ${stepKbps ?? '?'} kbps): logged only (${mode === 'ceiling' ? 'under the shares\' ceiling' : 'watch'})`)
        }
      }
    }

    // The calls to be in: a token for each it isn't in yet, and who has a strike where it is. A token is minted only for
    // a room that is a real call channel now (round 1, N1: a channel deleted mid-call left its room in the watch set,
    // and the meter was handed a token that made LiveKit build the room again). Rooms it's already in need no token and
    // leave on their own once nothing's published.
    const whoIn = new Map(ask.in.map((x) => [x.room, x.who.filter((w) => !isMeter(w))]))
    const toMint = [...watch].filter((name) => !whoIn.has(name))
    const real = toMint.length
      ? new Set((await fastify.db.select({ id: channels.id }).from(channels).where(inArray(channels.id, toMint))).map((c) => c.id))
      : new Set<string>()
    // Its own identities where it is: anyone else there with a meter's identity is taken out (round 2, S3)
    await meterOwn(fastify, ask.in, toMint.filter((name) => real.has(name)))
    const rooms = await Promise.all([...watch].map(async (name) => ({
      room: name,
      ...(!whoIn.has(name) && real.has(name) && { tokens: await meterTokens(name) }),
      struck: await struckIn(fastify, name, whoIn.get(name) ?? []),
    })))
    return reply.header('Cache-Control', 'no-store').send({ rooms })
  })
}

export default meterRoutes
