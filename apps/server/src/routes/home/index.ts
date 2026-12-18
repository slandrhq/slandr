import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { HOME_EVENTS_DAYS, HomeCardsSchema, Permissions, SocketEvents, readHomeCards, type HomeHeld, type HomeVoiceServer, type Permission, issueWords } from '@slandr/shared'
import { reports, servers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { unreadMentions } from '../../lib/unreadMentions.js'
import { followedThreads } from '../../lib/threads.js'
import { can, memberAccesses, type ServerAccess } from '../../lib/access.js'
import { callChannelsSeenIn, channelsInCall, voiceStateOf } from '../../lib/voice.js'
import { stagesOf } from '../../lib/stage.js'
import { upcomingEvents } from '../../lib/serverEvents.js'
import { heldCounts } from '../../lib/held.js'
import { matchCounts } from '../../lib/evasion.js'
import { serverReviewCounts } from '../../lib/banReview.js'
import { REPORT_HANDLING, rehomeReportsAboutHandlers } from '../../lib/reports.js'
import { config } from '../../config.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { raidMuteCount } from '../../lib/raidVoice.js'

const LIST_DEFAULT = 20
const LIST_MAX = 50
// Threads read before the channels you can't read are taken out: past this, `total` and `unread` count the newest only.
const THREADS_MOST = 200

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The servers you're in (not the ones an Admin looks into), each with what you can do there, in one query whatever
 * their number; with ?serverId=, only that one (a card refreshing one server's part). A string when it's bad.
 */
async function yourServers(request: FastifyRequest): Promise<Map<string, ServerAccess> | string> {
  const { serverId } = request.query as { serverId?: string }
  if (serverId !== undefined && !UUID.test(serverId)) return 'serverId: a server’s id' // i18n-english: an API caller's mistake (the app never sends one)
  return memberAccesses(request.server.db, request.user!.id, serverId)
}

// i18n-english: what an API caller's mistake gets (the app never sends one), as the two messages below
const badRequest = (reply: FastifyReply, message: string) => reply.status(400).send({ error: 'Bad request', message })

/** ?limit=, 1 to 50 (20 when left out); a message when it's anything else. */
function parseLimit(q: Record<string, string | undefined>): number | string {
  if (q.limit === undefined) return LIST_DEFAULT
  const n = Number(q.limit)
  if (!Number.isInteger(n) || n < 1 || n > LIST_MAX) return `limit: 1 to ${LIST_MAX}` // i18n-english: an API caller's mistake
  return n
}

/**
 * What Home's cards can't read a server at a time (0.9.13): the messages
 * that mention you, and the threads you follow, across all your servers,
 * each in one request; and (0.9.14) the calls going on, the events coming
 * up and what waits for you as a moderator, the same way, and your order
 * of the cards. The rest of Home reads what was there already
 * (/api/servers, /api/dms, /api/friends).
 */
const homeRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/users/me/mentions?limit=
  // The messages that mention you and you haven't read, newest first:
  // who, what, where and when. Exactly the ones GET /api/servers counts
  // in `mentions` (top-level messages, in channels you can see, by name
  // or @everyone, @here or one of your roles unless you ignore those
  // there); `total` is all of them, whatever the limit. Where you can
  // see a channel but not read its history, `preview` is empty.
  // ----------------------------------------------------------------
  fastify.get('/me/mentions', {
    preHandler: [requireAuth, rateLimit('homeLists', 'mentions')],
    async handler(request, reply) {
      const limit = parseLimit(request.query as Record<string, string | undefined>)
      if (typeof limit === 'string') return badRequest(reply, limit)
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await unreadMentions(fastify.db, request.user!.id, limit))
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/threads?limit=
  // The threads you follow in every server you're in, those with replies
  // you haven't seen first, then by latest reply. `total` is how many you
  // follow and `unread` how many of them have news, whatever the limit.
  // ----------------------------------------------------------------
  fastify.get('/me/threads', {
    preHandler: [requireAuth, rateLimit('homeLists', 'threads')],
    async handler(request, reply) {
      const limit = parseLimit(request.query as Record<string, string | undefined>)
      if (typeof limit === 'string') return badRequest(reply, limit)
      const all = await followedThreads(fastify.db, request.user!.id, { most: THREADS_MOST })
      return reply.send({ threads: all.slice(0, limit), total: all.length, unread: all.filter((t) => t.unread).length })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/voice?serverId= (0.9.14)
  // Who is in a call in each of your servers, as GET /api/servers/:id/voice
  // says it, for every server at once: each voice channel with someone in
  // it and each live stage, in the channels you can see there (the same
  // test), with their names. Servers with nothing on are left out.
  // ?serverId= for one server's only.
  // ----------------------------------------------------------------
  fastify.get('/me/voice', {
    preHandler: [requireAuth, rateLimit('homeLists', 'voice')],
    async handler(request, reply) {
      const yours = await yourServers(request)
      if (typeof yours === 'string') return badRequest(reply, yours)
      const out: HomeVoiceServer[] = []
      if (config.VOICE) {
        // The channels you see in all of them in one query; which have a call or a live stage in one round trip each
        const seen = await callChannelsSeenIn(fastify, yours, request.user!.id)
        const [busy, stages] = await Promise.all([
          channelsInCall(fastify, seen.map((c) => c.id)), stagesOf(fastify, seen.filter((c) => c.type === 'stage').map((c) => c.id)),
        ])
        const on = new Set([...busy, ...Object.keys(stages)])
        for (const serverId of yours.keys()) {
          const here = seen.filter((c) => c.serverId === serverId && on.has(c.id))
          if (!here.length) continue
          const channels = await voiceStateOf(fastify, serverId, here.filter((c) => busy.includes(c.id)).map((c) => c.id))
          const names: HomeVoiceServer['names'] = {}
          for (const c of here) names[c.id] = { name: c.name, type: c.type as 'voice' | 'stage' }
          out.push({ serverId, channels, stages: Object.fromEntries(here.flatMap((c) => (stages[c.id] ? [[c.id, stages[c.id]]] : []))), names })
        }
      }
      return reply.send({ enabled: config.VOICE, servers: out })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/events?serverId= (0.9.14)
  // The events in your servers that are live or start in the next seven
  // days, in channels you can see (an event in a place counts everywhere):
  // live ones first, then the soonest. Each as GET /api/servers/:id/events
  // says it, with its serverId. ?serverId= for one server's only.
  // ----------------------------------------------------------------
  fastify.get('/me/events', {
    preHandler: [requireAuth, rateLimit('homeLists', 'events')],
    async handler(request, reply) {
      const yours = await yourServers(request)
      if (typeof yours === 'string') return badRequest(reply, yours)
      const events = await upcomingEvents(fastify, yours, request.user!.id, HOME_EVENTS_DAYS)
      events.sort((a, b) => Number(b.live) - Number(a.live) || a.startsAt.localeCompare(b.startsAt))
      return reply.send({ events: events.slice(0, LIST_MAX) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/held?serverId= (0.9.14)
  // What waits for you as a moderator, per server, as that server's Reports
  // page counts it for you: only where the page is yours (the Principal, or
  // Manage messages, Remove or Ban members), its open reports, and the
  // messages held in channels where you hold Manage messages. Servers
  // where nothing waits are left out; no channel is named. `moderates`:
  // whether any server's Reports page is yours, waiting or not (Home's
  // card is for you, and Appearance lists it). ?serverId= for one server's.
  // ----------------------------------------------------------------
  fastify.get('/me/held', {
    preHandler: [requireAuth, rateLimit('homeLists', 'held')],
    async handler(request, reply) {
      const yours = await yourServers(request)
      if (typeof yours === 'string') return badRequest(reply, yours)
      const moderated = new Map([...yours].filter(([, access]) => access.isOwner || can(access, REPORT_HANDLING as Permission)))
      const ids = [...moderated.keys()]
      const [open, held] = await Promise.all([
        ids.length
          ? fastify.db.select({ serverId: reports.serverId, n: sql<number>`count(*)::int`, aboutMe: sql<number>`(count(*) filter (where ${reports.targetUserId} = ${request.user!.id} and ${reports.kind} in ('message', 'user')))::int` }).from(reports)
            .where(and(eq(reports.scope, 'server'), inArray(reports.serverId, ids), eq(reports.status, 'open'))).groupBy(reports.serverId)
          : [],
        heldCounts(fastify, request.user!.id, moderated),
      ])
      // Members who may belong to someone banned (0.9.18, part four), and bans for good up for review (0.9.21), for
      // whoever holds Ban members
      const members = await matchCounts(fastify.db, moderated)
      const reviews = await serverReviewCounts(fastify.db, ids.filter((id) => { const a = moderated.get(id)!; return a.isOwner || can(a, Permissions.BAN_MEMBERS) }))
      const alerts = new Set(ids.length ? (await fastify.db.select({ id: servers.id }).from(servers).where(and(inArray(servers.id, ids), isNotNull(servers.raidAt)))).map((r) => r.id) : [])
      const out: HomeHeld[] = []
      for (const serverId of ids) {
        const row = open.find((r) => r.serverId === serverId)
        // Reports about you that nobody else there can see go to the Admins now (0.9.18)
        if (row?.aboutMe) await rehomeReportsAboutHandlers(fastify, serverId, request.user!.id)
        // People's report about you isn't on your Reports page (0.9.18)
        const n = (row?.n ?? 0) - (row?.aboutMe ?? 0), h = held.get(serverId) ?? 0
        // A raid alert is one thing waiting, leading the server's row (0.9.18, part seven), until it's not a raid or the lockdown lifts
        const raid = alerts.has(serverId) ? { muted: await raidMuteCount(fastify, serverId) } : null
        const m = members.get(serverId) ?? 0, b = reviews.get(serverId) ?? 0
        if (n || h || m || b || raid) out.push({ serverId, held: h, reports: n, ...(m && { members: m }), ...(b && { bansToReview: b }), ...(raid && { raid }) })
      }
      return reply.send({ servers: out, moderates: moderated.size > 0 })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/home-cards (0.9.14)
  // PUT /api/users/me/home-cards  { order, hidden }
  // Your order of Home's cards and the ones you pushed away, on your
  // account so every device shows the same. Ids are kept as sent, known
  // here or not (a module's card survives the module being off). Empty
  // lists put Slandr's order back. Your other devices hear it (home:cards).
  // ----------------------------------------------------------------
  fastify.get('/me/home-cards', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const [row] = await fastify.db.select({ homeCards: user.homeCards }).from(user).where(eq(user.id, request.user!.id)).limit(1)
      return reply.send({ homeCards: readHomeCards(row?.homeCards) })
    },
  })

  fastify.put('/me/home-cards', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const parsed = HomeCardsSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const homeCards = parsed.data.order.length || parsed.data.hidden.length ? parsed.data : null
      await fastify.db.update(user).set({ homeCards: homeCards && JSON.stringify(homeCards) }).where(eq(user.id, request.user!.id))
      fastify.io.to(userRoom(request.user!.id)).emit(SocketEvents.HOME_CARDS, { homeCards })
      return reply.send({ homeCards })
    },
  })
}

export default homeRoutes
