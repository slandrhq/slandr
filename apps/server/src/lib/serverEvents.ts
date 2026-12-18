import type { FastifyInstance } from 'fastify'
import { and, asc, count, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm'
import { EVENT_DEFAULT_HOURS, EVENT_LINGER_HOURS, Permissions, SocketEvents, type ServerEvent, type Translate } from '@slandr/shared'
import { channels, serverEventInterest, serverEvents, servers, user } from '../db/index.js'
import { config } from '../config.js'
import { ageOpenSql, can, visibleChannelsInSql, type ServerAccess } from './access.js'
import { notify, noticeSubject } from './reports.js'
import { sendPush, wordsOfUsers } from './push.js'
import { stagesOf } from './stage.js'
import { seenByWholeServer } from './overrides.js'
import { serverRoom } from '../socket/handlers/presence.js'
import { avatarOf } from './avatar.js'

/**
 * Scheduled events (0.9.11): something happening in a server at a time, in
 * a stage, a voice channel or a place. An event is "live" while its stage
 * is live as this event, or from its start until its end (two hours when
 * it has none). Its Interested people are told once when it starts: by
 * whoever starts its stage, or by the clock (sweepEvents, each half minute).
 */
type Row = typeof serverEvents.$inferSelect
const HOUR = 3600_000
const endOf = (e: { startsAt: Date; endsAt: Date | null }) => e.endsAt ?? new Date(e.startsAt.getTime() + EVENT_DEFAULT_HOURS * HOUR)

/** Whether you may change or cancel it: anyone's with Manage events, your own with Create events. */
export const canEditEvent = (access: ServerAccess, event: { createdBy: string | null }, userId: string) =>
  can(access, Permissions.MANAGE_EVENTS) || (event.createdBy === userId && can(access, Permissions.CREATE_EVENTS))

/** The server's events hear that something about them changed, and read the list again. */
export const eventsChanged = (fastify: FastifyInstance, serverId: string) => { fastify.io.to(serverRoom(serverId)).emit(SocketEvents.EVENTS_CHANGED, { serverId }) }

/**
 * Only someone's Interested changed (0.9.14): the event's new count goes with it, so nobody reads the list again;
 * unless the event is in a channel not everyone in the server sees (or one asking the 18-or-older question), whose
 * event isn't named to the whole server: then as any other change.
 */
export async function interestChanged(fastify: FastifyInstance, event: { id: string; serverId: string; channelId: string | null }, interested: number) {
  const [c] = event.channelId
    ? await fastify.db.select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, ageRestricted: channels.ageRestricted })
      .from(channels).where(eq(channels.id, event.channelId)).limit(1)
    : []
  if (c && (c.ageRestricted || !(await seenByWholeServer(fastify.db, { ...c, serverId: event.serverId })))) return eventsChanged(fastify, event.serverId)
  fastify.io.to(serverRoom(event.serverId)).emit(SocketEvents.EVENTS_CHANGED, { serverId: event.serverId, eventId: event.id, interested })
}

/**
 * These events as this person sees them. An event in a channel they can't see isn't theirs to see, nor one in an
 * age-restricted channel before they've said they're 18 or older (0.9.14).
 */
export async function describeEvents(fastify: FastifyInstance, serverId: string, userId: string, access: ServerAccess, rows: Row[], withPeople = false): Promise<ServerEvent[]> {
  return describeEventsIn(fastify, new Map([[serverId, access]]), userId, rows, withPeople)
}

/** The same for events of several servers at once, each by what the person can do in its server (Home's Coming up). */
async function describeEventsIn(fastify: FastifyInstance, accesses: Map<string, ServerAccess>, userId: string, rows: Row[], withPeople = false): Promise<ServerEvent[]> {
  rows = rows.filter((r) => accesses.has(r.serverId))
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const channelIds = [...new Set(rows.flatMap((r) => r.channelId ?? []))]
  const seen = channelIds.length
    ? await fastify.db.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels)
      .where(and(inArray(channels.id, channelIds), visibleChannelsInSql(accesses, userId), ageOpenSql(userId)))
    : []
  const counts = await fastify.db.select({ eventId: serverEventInterest.eventId, n: count(), mine: sql<boolean>`bool_or(${serverEventInterest.userId} = ${userId})` })
    .from(serverEventInterest).where(inArray(serverEventInterest.eventId, ids)).groupBy(serverEventInterest.eventId)
  const makerIds = [...new Set(rows.flatMap((r) => r.createdBy ?? []))]
  const makers = makerIds.length ? await fastify.db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, makerIds)) : []
  const stages = await stagesOf(fastify, seen.filter((c) => c.type === 'stage').map((c) => c.id))
  const people = withPeople
    ? await fastify.db.select({ eventId: serverEventInterest.eventId, id: user.id, name: user.name, image: avatarOf(user) })
      .from(serverEventInterest).innerJoin(user, eq(user.id, serverEventInterest.userId)).where(inArray(serverEventInterest.eventId, ids)).orderBy(asc(serverEventInterest.createdAt)).limit(12)
    : []
  const now = Date.now()
  return rows.flatMap((r) => {
    const channel = r.channelId ? seen.find((c) => c.id === r.channelId) ?? null : null
    // Somewhere they can't see (or a channel since deleted, for an event that isn't in a place): not shown
    if (r.kind !== 'place' && r.channelId && !channel) return []
    const c = counts.find((x) => x.eventId === r.id)
    const onStage = !!channel && stages[channel.id]?.eventId === r.id
    return [{
      id: r.id, serverId: r.serverId, name: r.name, description: r.description, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt?.toISOString() ?? null,
      kind: r.kind as ServerEvent['kind'], channel, place: r.place, createdBy: makers.find((m) => m.id === r.createdBy) ?? null,
      interested: c?.n ?? 0, mine: !!c?.mine, live: onStage || (now >= r.startsAt.getTime() && now < endOf(r).getTime()), canEdit: canEditEvent(accesses.get(r.serverId)!, r, userId),
      ...(withPeople && { people: people.filter((p) => p.eventId === r.id).map(({ id, name, image }) => ({ id, name, image })) }),
    }]
  })
}

/**
 * A server's events that are coming up, happening, or ended within the last day; soonest first. With `past` (0.9.19,
 * for whoever holds Manage events: the seed tool moves its own events on rather than making new ones), the ones that
 * ended before that too, the newest 200 of them after the rest.
 */
export async function listEvents(fastify: FastifyInstance, serverId: string, userId: string, access: ServerAccess, { past = false } = {}) {
  const ends = sql`coalesce(${serverEvents.endsAt}, ${serverEvents.startsAt} + make_interval(hours => ${EVENT_DEFAULT_HOURS}))`
  const rows = await fastify.db.select().from(serverEvents)
    .where(and(eq(serverEvents.serverId, serverId), gt(ends, sql`now() - make_interval(hours => ${EVENT_LINGER_HOURS})`)))
    .orderBy(asc(serverEvents.startsAt)).limit(200)
  const ended = past
    ? await fastify.db.select().from(serverEvents)
      .where(and(eq(serverEvents.serverId, serverId), lte(ends, sql`now() - make_interval(hours => ${EVENT_LINGER_HOURS})`)))
      .orderBy(desc(serverEvents.startsAt)).limit(200)
    : []
  return describeEvents(fastify, serverId, userId, access, [...rows, ...ended])
}

/**
 * Home's Coming up (0.9.14): the events of these servers that are live, or start in the next `days` days, as this
 * person sees them, in one read. A cancelled event is deleted, so never here; one that ended has gone, whatever the server's page keeps.
 */
export async function upcomingEvents(fastify: FastifyInstance, accesses: Map<string, ServerAccess>, userId: string, days: number) {
  if (!accesses.size) return []
  const rows = await fastify.db.select().from(serverEvents)
    .where(and(inArray(serverEvents.serverId, [...accesses.keys()]), gt(sql`coalesce(${serverEvents.endsAt}, ${serverEvents.startsAt} + make_interval(hours => ${EVENT_DEFAULT_HOURS}))`, sql`now()`),
      lte(serverEvents.startsAt, sql`now() + make_interval(days => ${days})`)))
    .orderBy(asc(serverEvents.startsAt)).limit(200)
  return describeEventsIn(fastify, accesses, userId, rows)
}

/**
 * It's starting: everyone who marked it Interested is told, once (a notice
 * in the app, and a push to their devices). Whoever started it isn't.
 */
export async function announceStart(fastify: FastifyInstance, eventId: string, by?: string) {
  const [event] = await fastify.db.update(serverEvents).set({ notifiedAt: new Date() })
    .where(and(eq(serverEvents.id, eventId), isNull(serverEvents.notifiedAt))).returning()
  if (!event) return
  const [server] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, event.serverId)).limit(1)
  const [channel] = event.channelId ? await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, event.channelId)).limit(1) : []
  // In each person's language (0.9.20), each sentence whole: where it is, and the server (or "a server")
  const v = { event: event.name, channel: channel?.name, place: event.place, server: server?.name }
  const text = (t: Translate) => (server
    ? (channel ? t('{{event}} is starting in {{channel}} ({{server}}).', v) : event.place ? t('{{event}} is starting at {{place}} ({{server}}).', v) : t('{{event}} is starting ({{server}}).', v))
    : (channel ? t('{{event}} is starting in {{channel}} (a server).', v) : event.place ? t('{{event}} is starting at {{place}} (a server).', v) : t('{{event}} is starting (a server).', v)))
  const starting = (t: Translate) => (channel ? t('Starting now in {{channel}}', v) : event.place ? t('Starting now at {{place}}', v) : t('Starting now'))
  const interested = (await fastify.db.select({ userId: serverEventInterest.userId }).from(serverEventInterest).where(eq(serverEventInterest.eventId, eventId))).map((r) => r.userId).filter((id) => id !== by)
  for (const userId of interested) await notify(fastify, userId, text, 'event', noticeSubject.event(event.id)).catch(() => {})
  const wordsOf = await wordsOfUsers(fastify.db, interested)
  const url = event.channelId ? `${config.CLIENT_URL}/channels/${event.serverId}/${event.channelId}` : `${config.CLIENT_URL}/channels/${event.serverId}?events=1`
  await sendPush(fastify, interested.map((userId) => ({ userId, payload: { title: event.name, body: starting(wordsOf(userId)), tag: `event-${event.id}`, url, icon: null }, topic: event.id.replace(/-/g, '').slice(0, 32) })))
    .catch((err) => fastify.log.warn({ err }, 'sending event pushes failed'))
  eventsChanged(fastify, event.serverId)
}

/** The clock: events whose time has come (within the last hour: a server that was down doesn't announce yesterday's) and nobody was told yet. */
export async function sweepEvents(fastify: FastifyInstance) {
  const due = await fastify.db.select({ id: serverEvents.id }).from(serverEvents)
    .where(and(isNull(serverEvents.notifiedAt), lte(serverEvents.startsAt, sql`now()`), gt(serverEvents.startsAt, sql`now() - interval '1 hour'`))).limit(100)
  for (const e of due) await announceStart(fastify, e.id)
}
