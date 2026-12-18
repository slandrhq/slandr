import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { InstancePermissions, Permissions, SocketEvents, hasInstanceAccess, type Permission, type UserNotice, type Translate } from '@slandr/shared'
import { instanceRoles, memberRoles, reportReporters, reports, roles, serverMembers, servers, user, userNotices, type ReporterProfile } from '../db/index.js'
import { ADMINS_ROOM, serverRoom, userRoom } from '../socket/handlers/presence.js'
import { can, getServerAccess } from './access.js'
import { getInstanceAccess } from './instanceAccess.js'
import { isMediaKey } from './media.js'
import { getStorage } from './storage.js'
import { auditServer } from './audit.js'
import { wordsFor } from './i18n.js'

// Reports (3.47, 4.7, 6.12): made by people or by the filters, handled by a
// server's moderators or by Instance admin, and, once closed, a short
// notice to whoever reported it (3.50).

// Who handles a server's reports: anyone who can delete messages, kick or
// ban there (the Principal and administrators included).
export const REPORT_HANDLING = Permissions.MANAGE_MESSAGES | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS
export const HANDLES_INSTANCE_REPORTS = InstancePermissions.HANDLE_REPORTS


type Snapshot = Record<string, unknown>

/**
 * A report, or another reporter on the open one about the same thing (a
 * message, or a person in the same place). Returns the report's id.
 *
 * A person (0.9.18) comes with `profile`, their name, picture and About as they are now: the first report keeps it as
 * its snapshot, and each reporter keeps their own (reporting again refreshes it), each with a copy of an uploaded
 * picture under reports/<report>/, so changing or removing the avatar, or deleting the account, can't take it away.
 */
export async function fileReport(fastify: FastifyInstance, r: {
  scope: 'server' | 'instance'
  serverId: string | null
  kind: 'message' | 'user' | 'filter' | 'spam' | 'server' | 'link'
  reason: string
  messageId?: string | null
  channelId?: string | null
  targetUserId: string | null
  snapshot: Snapshot
  profile?: Omit<ReporterProfile, 'picture'>
  reporter?: { id: string; reason: string; details?: string | null; clearNotes?: boolean }
}) {
  const db = fastify.db
  let id: string | undefined
  // People reporting the same message (or person) join one open report.
  if (r.kind === 'message' || r.kind === 'user') {
    const [open] = await db
      .select({ id: reports.id })
      .from(reports)
      .where(and(
        eq(reports.status, 'open'), eq(reports.kind, r.kind),
        r.kind === 'message' ? eq(reports.messageId, r.messageId!) : eq(reports.targetUserId, r.targetUserId!),
        r.serverId ? eq(reports.serverId, r.serverId) : isNull(reports.serverId),
      ))
      .limit(1)
    id = open?.id
  }
  let created = false
  if (!id) {
    ;[{ id }] = await db.insert(reports).values({
      scope: r.scope, serverId: r.serverId, kind: r.kind, reason: r.reason, messageId: r.messageId ?? null,
      channelId: r.channelId ?? null, targetUserId: r.targetUserId, snapshot: r.snapshot,
    }).returning({ id: reports.id })
    created = true
  }
  if (r.kind === 'user' && r.profile) {
    const profile = { ...r.profile, picture: await pictureFor(fastify, id!, r.profile.image) }
    if (created && profile.picture) await db.update(reports).set({ snapshot: { ...r.snapshot, picture: profile.picture } }).where(eq(reports.id, id!))
    if (r.reporter) await reporterAgain(fastify, id!, r.reporter, profile)
  } else if (r.reporter) {
    const row = { reportId: id!, reporterId: r.reporter.id, reason: r.reporter.reason, details: r.reporter.details || null }
    // Anything but a person reported again stays as it was first said.
    await db.insert(reportReporters).values(row).onConflictDoNothing()
  }
  reportsChanged(fastify, r.scope, r.serverId)
  // People's report about the server's only moderator (0.9.18): they can't see it, so it goes to the instance's Admins
  if (r.scope === 'server' && r.serverId && r.targetUserId && PEOPLES_KINDS.includes(r.kind)) await rehomeReportsAboutHandlers(fastify, r.serverId, r.targetUserId)
  return id!
}

/**
 * People's open reports in a server about someone who is now its only moderator (0.9.18) go to the instance's Admins,
 * passed up by Slandr (audited, with no actor): they can't see a report about themselves, and nobody else there can.
 * Run when one is filed, when someone looks (their queue, Home), and after roles, membership or ownership change
 * (rehomeSoon, from each place that changes them), so a moderator leaving can't leave one seen by nobody. `about`: only reports about them.
 */
export async function rehomeReportsAboutHandlers(fastify: FastifyInstance, serverId: string, about?: string) {
  const db = fastify.db
  const waiting = and(eq(reports.scope, 'server'), eq(reports.serverId, serverId), eq(reports.status, 'open'), isNull(reports.passedUpAt), inArray(reports.kind, PEOPLES_KINDS))
  const targets = await db.selectDistinct({ id: reports.targetUserId }).from(reports).where(and(waiting, about ? eq(reports.targetUserId, about) : isNotNull(reports.targetUserId)))
  let moved = 0
  for (const t of targets) {
    if (!t.id || !(await onlyServerHandler(fastify, serverId, t.id))) continue
    const up = await db.update(reports).set({ passedUpAt: new Date() }).where(and(waiting, eq(reports.targetUserId, t.id)))
      .returning({ id: reports.id, kind: reports.kind, reason: reports.reason })
    for (const r of up) {
      await auditServer(db, { actorId: null, serverId, category: 'moderation', action: 'report.pass-up', targetUserId: t.id, details: { kind: r.kind, reason: r.reason, auto: true } })
    }
    moved += up.length
  }
  if (moved) {
    reportsChanged(fastify, 'server', serverId)
    reportsChanged(fastify, 'instance', null)
  }
  return moved
}

/** The kinds people report (0.9.18): only these are kept from the one they're about; what filters catch has no reporter. */
export const PEOPLES_KINDS: string[] = ['message', 'user']

/** Whether `userId` handles this server's reports and nobody else there does (0.9.18). */
export async function onlyServerHandler(fastify: FastifyInstance, serverId: string, userId: string) {
  const a = await getServerAccess(fastify.db, userId, serverId)
  if (!a || !(a.isOwner || can(a, REPORT_HANDLING as Permission))) return false
  return !(await othersHandleServerReports(fastify, serverId, userId))
}

/** Whether `userId` handles the instance's reports and nobody else does (0.9.18): only ever the Creator, with nobody above. */
export async function onlyInstanceHandler(fastify: FastifyInstance, userId: string) {
  if (!hasInstanceAccess(await getInstanceAccess(fastify.db, userId), InstancePermissions.HANDLE_REPORTS)) return false
  return !(await othersHandleInstanceReports(fastify, userId))
}

/**
 * A reporter on a person's report (0.9.18): first time, their reason, note and look at the profile; again while it's
 * open, their newer reason and look, the note added to the ones before (each with its time; `clearNotes` takes back
 * their earlier ones first), and the time they did. A picture of theirs nothing else names any more is removed.
 */
async function reporterAgain(fastify: FastifyInstance, reportId: string, who: { id: string; reason: string; details?: string | null; clearNotes?: boolean }, profile: ReporterProfile) {
  const db = fastify.db
  const now = new Date()
  const note = who.details?.trim() ? { text: who.details.trim(), at: now.toISOString() } : null
  const [before] = await db.select().from(reportReporters).where(and(eq(reportReporters.reportId, reportId), eq(reportReporters.reporterId, who.id))).limit(1)
  if (!before) {
    await db.insert(reportReporters).values({ reportId, reporterId: who.id, reason: who.reason, details: note?.text ?? null, notes: note ? [note] : [], profile })
      .onConflictDoNothing()
    return
  }
  // A row from before 0.9.18 holds its one note in details
  const earlier = who.clearNotes ? [] : before.notes.length ? before.notes : before.details ? [{ text: before.details, at: before.createdAt.toISOString() }] : []
  const notes = note ? [...earlier, note] : earlier
  await db.update(reportReporters)
    .set({ reason: who.reason, details: notes[0]?.text ?? null, notes, profile, updatedAt: now })
    .where(and(eq(reportReporters.reportId, reportId), eq(reportReporters.reporterId, who.id)))
  const old = before.profile?.picture
  if (old && old !== profile.picture && !(await picturesNamed(fastify, reportId)).has(old)) await getStorage().remove(old).catch(() => {})
}

/** The pictures a report's snapshot and reporters still name, by key, and what each was a copy of. */
async function picturesNamed(fastify: FastifyInstance, reportId: string) {
  const rows = await fastify.db.execute<{ key: string; image: string | null }>(sql`
    select snapshot->>'picture' as key, snapshot->>'image' as image from reports where id = ${reportId} and snapshot->>'picture' is not null
    union all select profile->>'picture', profile->>'image' from report_reporters where report_id = ${reportId} and profile->>'picture' is not null`)
  return new Map(rows.rows.map((x) => [x.key, x.image]))
}

/**
 * The report's own copy of an uploaded avatar (0.9.18): the copy it already keeps of the same picture, or a new one
 * (an animation's still) at reports/<report>/<random>.webp. Null for a letter, no picture, or one that can't be copied
 * (gone already, or a full disk): the report then shows their letter.
 */
async function pictureFor(fastify: FastifyInstance, reportId: string, image: string | null): Promise<string | null> {
  const key = image?.startsWith('/media/') ? image.slice('/media/'.length) : null
  if (!key || !isMediaKey(key)) return null
  for (const [kept, of] of await picturesNamed(fastify, reportId)) if (of === image) return kept
  const still = key.replace(/\.anim\.webp$/, '.webp')
  try {
    const chunks: Buffer[] = []
    for await (const chunk of await getStorage().get(still)) chunks.push(Buffer.from(chunk as Buffer))
    const dest = `reports/${reportId}/${randomBytes(16).toString('hex')}.webp`
    await getStorage().put(dest, Buffer.concat(chunks), 'image/webp')
    return dest
  } catch (err) {
    fastify.log.warn({ err, key: still }, 'could not keep a reported person’s picture')
    return null
  }
}

/** A report's picture, as those handling it fetch it: /api/reports/<report>/picture/<name>. */
export const pictureUrl = (key: string | null | undefined) => {
  const m = key?.match(/^reports\/([0-9a-f-]{36})\/([a-f0-9]{32}\.webp)$/)
  return m ? `/api/reports/${m[1]}/picture/${m[2]}` : null
}

/** Every file kept for some reports (0.9.18), for when they go: their pictures, under reports/<report>/. */
export async function removeReportFiles(fastify: FastifyInstance, reportIds: string[]) {
  const storage = getStorage()
  for (const id of reportIds) {
    for await (const f of storage.list(`reports/${id}/`)) await storage.remove(f.key).catch((err) => fastify.log.warn({ err, key: f.key }, 'could not remove a report’s picture'))
  }
}

// The app, for rehomeSoon from code that has none at hand (sign-in, deactivation, Discord's roles): set at start
let app: FastifyInstance | null = null
export function bindReports(fastify: FastifyInstance) { app = fastify }

/**
 * After a change to who handles some servers' reports (roles given or taken, a role's permissions, someone removed,
 * banned, leaving, deactivated or deleted, the server changing hands), once it has committed: reports about whoever is
 * now a server's only moderator go to the Admins. In the background; a failure is logged, and the "looked at" check in
 * their queue and on Home catches anything missed.
 */
export function rehomeSoon(serverIds: (string | null | undefined)[]) {
  const fastify = app
  if (!fastify) return
  for (const serverId of new Set(serverIds.filter((s): s is string => !!s))) {
    void rehomeReportsAboutHandlers(fastify, serverId).catch((err) => fastify.log.error({ err, serverId }, 'passing reports up failed'))
  }
}

/** The servers someone is a member of, for rehomeSoon after their account changes (read before it's deleted). */
export async function serversOf(fastify: { db: FastifyInstance['db'] } | null, userId: string, db = fastify?.db) {
  if (!db) return []
  return (await db.select({ id: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, userId))).map((r) => r.id)
}

/**
 * Whether someone besides `userId` handles the instance's reports (0.9.18): a report about an Admin is hidden from
 * them, so someone else must see it; when nobody else can, the Creator still does (with who reported it left out).
 */
export async function othersHandleInstanceReports(fastify: FastifyInstance, userId: string) {
  const candidates = await fastify.db.select({ id: user.id }).from(user)
    .leftJoin(instanceRoles, eq(instanceRoles.id, user.instanceRoleId))
    .where(and(ne(user.id, userId), isNull(user.deactivatedAt), eq(user.isBot, false), or(eq(user.role, 'creator'), sql`(${instanceRoles.permissions} & ${InstancePermissions.HANDLE_REPORTS}) <> 0`)))
    .limit(50)
  for (const c of candidates) if (hasInstanceAccess(await getInstanceAccess(fastify.db, c.id), InstancePermissions.HANDLE_REPORTS)) return true
  return false
}

/** Whether someone besides `userId` handles this server's reports (0.9.18): the Principal, or a role that does. */
export async function othersHandleServerReports(fastify: FastifyInstance, serverId: string, userId: string) {
  // Only a person who can act: not a deactivated account (it keeps its memberships and roles) and not a bot
  const [s] = await fastify.db.select({ ownerId: servers.ownerId }).from(servers).innerJoin(user, eq(user.id, servers.ownerId))
    .where(and(eq(servers.id, serverId), isNull(user.deactivatedAt), eq(user.isBot, false))).limit(1)
  if (s && s.ownerId !== userId) return true
  const bits = BigInt(REPORT_HANDLING) | BigInt(Permissions.ADMINISTRATOR)
  const candidates = await fastify.db.selectDistinct({ id: memberRoles.userId }).from(memberRoles)
    .innerJoin(roles, eq(roles.id, memberRoles.roleId))
    .innerJoin(user, eq(user.id, memberRoles.userId))
    .where(and(eq(memberRoles.serverId, serverId), ne(memberRoles.userId, userId), isNull(user.deactivatedAt), eq(user.isBot, false), sql`(${roles.permissions} & ${bits.toString()}::bigint) <> 0`))
    .limit(50)
  for (const c of candidates) {
    const a = await getServerAccess(fastify.db, c.id, serverId)
    if (a && (a.isOwner || can(a, REPORT_HANDLING as Permission))) return true
  }
  return false
}
/** Moderators' queues and badges refetch (the server's, or Instance admin's). */
export function reportsChanged(fastify: FastifyInstance, scope: 'server' | 'instance', serverId: string | null) {
  if (scope === 'instance' || !serverId) {
    fastify.io.to(ADMINS_ROOM).emit(SocketEvents.REPORTS_CHANGED, { serverId: null })
    return
  }
  // Only the server's connected moderators: members don't learn reports exist.
  void (async () => {
    const sockets = await fastify.io.in(serverRoom(serverId)).fetchSockets()
    const handles = new Map<string, Promise<boolean>>()
    for (const socket of sockets) {
      const id = socket.data.userId as string
      if (!handles.has(id)) handles.set(id, getServerAccess(fastify.db, id, serverId).then((a) => !!a && (a.isOwner || can(a, REPORT_HANDLING as Permission))))
      if (await handles.get(id)) socket.emit(SocketEvents.REPORTS_CHANGED, { serverId })
    }
  })().catch((err) => fastify.log.error({ err }, 'announcing reports failed'))
}

/**
 * Tell someone something once: live if they're here, otherwise when they're next.
 *
 * A notice about something that can change again (a setting locked, then unlocked; a server made public, then taken
 * off) names its subject (0.9.14): written for someone who has an unseen one of the same kind about the same subject,
 * the older is marked seen in the same transaction, so only the newest waits, and an open tab is told which it
 * replaces. Never for a held message (each carries the only copy of someone's words) or a report reviewed (each is
 * its own report): those are written without one.
 */
/**
 * A notice for one person. Its words are written in their language when it's made (0.9.20: older
 * notices stay as they were written): pass `(t) => t('…', { … })` and t is theirs; a string is kept as it is.
 */
export async function notify(fastify: FastifyInstance, userId: string, words: string | ((t: Translate) => string), kind: UserNotice['kind'] = 'report-reviewed', subject?: NoticeSubject) {
  const text = typeof words === 'string' ? words
    : words(wordsFor((await fastify.db.select({ language: user.language }).from(user).where(eq(user.id, userId)).limit(1))[0]))
  const { row, replaces } = await fastify.db.transaction(async (tx) => {
    let replaces: string[] = []
    if (subject) {
      // Two at once about the same subject for the same person wait for each other, so one is always the newest.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`notice:${userId}:${kind}:${subject}`}, 0))`)
      replaces = (await tx.update(userNotices).set({ seenAt: new Date() })
        .where(and(eq(userNotices.userId, userId), eq(userNotices.kind, kind), isNull(userNotices.seenAt), sql`${userNotices.data} ->> 'subject' = ${subject}`))
        .returning({ id: userNotices.id })).map((r) => r.id)
    }
    const [row] = await tx.insert(userNotices).values({ userId, kind, text, ...(subject && { data: { subject } }) }).returning()
    return { row, replaces }
  })
  const notice: UserNotice = { id: row.id, kind, text: row.text, createdAt: row.createdAt.toISOString(), ...(replaces.length ? { replaces } : {}) }
  fastify.io.to(userRoom(userId)).emit(SocketEvents.USER_NOTICE, notice)
}

/** What a notice is about, for the kinds that can say something new about the same thing (see notify). */
export type NoticeSubject = `server:${string}` | `webhook:${string}` | `event:${string}` | `sign-in:${string}` | 'instance'
export const noticeSubject = {
  server: (serverId: string, setting?: string): NoticeSubject => `server:${serverId}${setting ? `:${setting}` : ''}`,
  webhook: (webhookId: string): NoticeSubject => `webhook:${webhookId}`,
  event: (eventId: string): NoticeSubject => `event:${eventId}`,
  // A sign-in provider's connections (0.9.18): one notice a provider
  signIn: (providerId: string): NoticeSubject => `sign-in:${providerId}`,
  instance: 'instance' as NoticeSubject,
}

/**
 * Where a report's subject is, kept as a code beside its English (0.9.20, "Words the server stores in English"): a
 * message in a channel (its name kept too), in a group DM or a DM, a public server, a person. Said in the reader's words
 * when shown; a report from before keeps the English it was written with.
 */
export type ReportWhereKind = 'channel' | 'group' | 'dm' | 'public-server' | 'person'
type WhereSnapshot = { where?: string; whereKind?: ReportWhereKind; channelName?: string | null; name?: string }
/** A report's where in a language: in full ("a message in #general") and short for the queue ("in #general") */
export function reportWhere(t: Translate, s: WhereSnapshot): { full: string; short: string } {
  const channel = `#${s.channelName ?? ''}`
  switch (s.whereKind) {
    case 'channel': return { full: t('a message in {{channel}}', { channel }), short: t('in {{channel}}', { channel }) }
    case 'group': return { full: t('a message in a group DM'), short: t('in a group DM') }
    case 'dm': return { full: t('a message in a DM'), short: t('in a DM') }
    case 'public-server': return { full: t('a public server'), short: t('a public server') }
    case 'person': return { full: s.name ?? s.where ?? '', short: s.name ?? s.where ?? '' }
  }
  // (kept in English before 0.9.20: as it was written)
  const old = s.where ?? ''
  return { full: old, short: old.replace(/^a message /, '') }
}

/** What a reporter is told when their report closes: that it was reviewed, never what was done (in their words, 0.9.20). */
export function reviewedText(t: Translate, s: WhereSnapshot, outcome: 'acted' | 'dismissed') {
  const acted = outcome === 'acted'
  const named = (where: string) => (acted
    ? t('Your report about {{where}} was reviewed, and action was taken.', { where })
    : t('Your report about {{where}} was reviewed. No action was needed this time.', { where }))
  switch (s.whereKind) {
    case 'channel': return acted
      ? t('Your report about a message in {{channel}} was reviewed, and action was taken.', { channel: `#${s.channelName ?? ''}` })
      : t('Your report about a message in {{channel}} was reviewed. No action was needed this time.', { channel: `#${s.channelName ?? ''}` })
    case 'group': return acted ? t('Your report about a message in a group DM was reviewed, and action was taken.') : t('Your report about a message in a group DM was reviewed. No action was needed this time.')
    case 'dm': return acted ? t('Your report about a message in a DM was reviewed, and action was taken.') : t('Your report about a message in a DM was reviewed. No action was needed this time.')
    case 'public-server': return acted ? t('Your report about a public server was reviewed, and action was taken.') : t('Your report about a public server was reviewed. No action was needed this time.')
    case 'person': return named(s.name ?? s.where ?? '')
  }
  if (!s.where) return acted ? t('Your report about something you reported was reviewed, and action was taken.') : t('Your report about something you reported was reviewed. No action was needed this time.')
  // a report from before 0.9.20: its English where, as it was written
  return named(s.where)
}
