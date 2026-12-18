import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm'
import {
  CreateReportSchema, InstancePermissions, Permissions, ResolveReportSchema, hasInstanceAccess,
  type FrankCheck, type MyReportView, type Permission, type ReportView, type ReportedProfile, type UserNotice,
  issueWords,
  tk, FILLED_IN_LATER, type Translate,
} from '@slandr/shared'
import { channels, messageForwards, messages, reportReporters, reports, serverMembers, servers, user, userNotices } from '../../db/index.js'
import { requireAuth, requireSignedIn } from '../../middleware/requireAuth.js'
import { LOOKING_ONLY, actsBy, can, getChannelAccess, getServerAccess } from '../../lib/access.js'
import { PEOPLES_KINDS, REPORT_HANDLING, fileReport, notify, rehomeReportsAboutHandlers, onlyInstanceHandler, onlyServerHandler, othersHandleInstanceReports, pictureUrl, reportWhere, reportsChanged, reviewedText, type ReportWhereKind } from '../../lib/reports.js'
import { spanText } from '../../lib/safety.js'
import { heldCountFor } from '../../lib/held.js'
import { flaggedCount, matchCounts } from '../../lib/evasion.js'
import { instanceReviewCount } from '../../lib/banReview.js'
import { publicServerCard } from '../../lib/publicServers.js'
import { audit, auditServer } from '../../lib/audit.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { isPageRoot } from '../../lib/pages.js'
import { avatarOf } from '../../lib/avatar.js'
import { linkedTo } from '../../lib/people.js'
import { getInstanceAccess } from '../../lib/instanceAccess.js'
import { getStorage } from '../../lib/storage.js'
import type { ReporterProfile } from '../../db/index.js'
import { REFUSED_WORDS } from '../../lib/e2eeSend.js'

type Snapshot = {
  content?: string; channelName?: string | null; where?: string; whereKind?: ReportWhereKind; authorName?: string; at?: string
  name?: string; bio?: string | null; pattern?: string | null; why?: string; minutes?: number | null
  // A person reported (0.9.18): their avatar as it was then (a URL, a letter, or null), beside the name and About above,
  // and `picture`, the report's own copy of an uploaded one (a key under reports/<report>/)
  image?: string | null; picture?: string | null
  // What a filter or a link rule caught (0.9.12): the filter's name, and whether it was posted all the same
  filter?: string; letThrough?: boolean; link?: string | null; instance?: boolean
  // An encrypted message's words as the reporter's device showed them, and what the instance found when it checked them
  // (0.9.18 to 0.10.2): kept, and shown, in the reports filed then. 1.0.0 files none
  revealed?: boolean; context?: { authorName: string; content: string; at: string; checked?: FrankCheck }[]
  checked?: FrankCheck
}

// ------------------------------------------------------------------
// Reports (3.47, 4.7, 6.12). Mounted at /api.
// ------------------------------------------------------------------
/** What a filter or a link rule did, said whole for each kind of catch (0.9.20): posted and reported, refused, refused with a timeout */
const CAUGHT_WORDS: Record<string, [string, string, string]> = {
  scam: [tk('Posted, and reported: it has a link to a known scam site.', FILLED_IN_LATER), tk('Wasn’t posted: it has a link to a known scam site.', FILLED_IN_LATER), tk('Wasn’t posted: it has a link to a known scam site; timed out for {{length}}.', FILLED_IN_LATER)],
  invite: [tk('Posted, and reported: it has an invite to another server.', FILLED_IN_LATER), tk('Wasn’t posted: it has an invite to another server.', FILLED_IN_LATER), tk('Wasn’t posted: it has an invite to another server; timed out for {{length}}.', FILLED_IN_LATER)],
  channel: [tk('Posted, and reported: it has a link where none are taken.', FILLED_IN_LATER), tk('Wasn’t posted: it has a link where none are taken.', FILLED_IN_LATER), tk('Wasn’t posted: it has a link where none are taken; timed out for {{length}}.', FILLED_IN_LATER)],
  other: [tk('Posted, and reported: it has a link to a site that isn’t allowed.', FILLED_IN_LATER), tk('Wasn’t posted: it has a link to a site that isn’t allowed.', FILLED_IN_LATER), tk('Wasn’t posted: it has a link to a site that isn’t allowed; timed out for {{length}}.', FILLED_IN_LATER)],
  named: [tk('Posted, and reported: it matched the filter {{filter}} (“{{pattern}}”).', FILLED_IN_LATER), tk('Wasn’t posted: it matched the filter {{filter}} (“{{pattern}}”).', FILLED_IN_LATER), tk('Wasn’t posted: it matched the filter {{filter}} (“{{pattern}}”); timed out for {{length}}.', FILLED_IN_LATER)],
  nameOnly: [tk('Posted, and reported: it matched the filter {{filter}}.', FILLED_IN_LATER), tk('Wasn’t posted: it matched the filter {{filter}}.', FILLED_IN_LATER), tk('Wasn’t posted: it matched the filter {{filter}}; timed out for {{length}}.', FILLED_IN_LATER)],
  pattern: [tk('Posted, and reported: it matched “{{pattern}}”.', FILLED_IN_LATER), tk('Wasn’t posted: it matched “{{pattern}}”.', FILLED_IN_LATER), tk('Wasn’t posted: it matched “{{pattern}}”; timed out for {{length}}.', FILLED_IN_LATER)],
}
/** Why spam was caught, with what the last message said (0.9.20: whole sentences) */
const SPAM_WORDS: Record<string, string> = {
  burst: tk('Too many messages at once; timed out for {{minutes}} minutes. Last: “{{content}}”', FILLED_IN_LATER),
  repeat: tk('The same message again and again; timed out for {{minutes}} minutes. Last: “{{content}}”', FILLED_IN_LATER),
  mentions: tk('Mentioned too many people; timed out for {{minutes}} minutes. Last: “{{content}}”', FILLED_IN_LATER),
}

const reportRoutes: FastifyPluginAsync = async (fastify) => {
  const handlesServer = async (userId: string, serverId: string) => {
    const a = await getServerAccess(fastify.db, userId, serverId)
    // An instance Admin looking in as a moderator holds these; one looking in read-only doesn't.
    return !!a && (a.isOwner || can(a, REPORT_HANDLING as Permission))
  }
  const handlesInstance = (request: FastifyRequest) => hasInstanceAccess(request.user!.instance, InstancePermissions.HANDLE_REPORTS)

  // ----------------------------------------------------------------
  // POST /api/reports  { messageId | userId (+ serverId), reason, details? }
  // Report a message you can see, or a person. Server messages (and people
  // reported from a server) go to its moderators; DMs, group DMs and
  // profiles to Instance admin. The person reported never sees who.
  // ----------------------------------------------------------------
  fastify.post('/reports', {
    preHandler: [requireAuth, rateLimit('report')],
    async handler(request, reply) {
      const parsed = CreateReportSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      const { reason, details } = parsed.data
      // An encrypted message's words and their opening (0.9.18 to 0.10.2: franking), from an app before 1.0.0: this
      // version checks no such proof, so it takes none, whatever was reported
      if (parsed.data.revealed) return reply.status(409).send({ error: request.t('Conflict'), message: request.t(REFUSED_WORDS.ENCRYPTION_UNAVAILABLE.send), code: 'ENCRYPTION_UNAVAILABLE' })

      if (parsed.data.messageId) {
        const [m] = await fastify.db
          .select({ id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content, createdAt: messages.createdAt, deletedAt: messages.deletedAt, event: messages.event, e2eeEpoch: messages.e2eeEpoch })
          .from(messages).where(eq(messages.id, parsed.data.messageId)).limit(1)
        const access = m && await getChannelAccess(fastify.db, me, m.channelId)
        if (!m || m.deletedAt || m.event || !access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY) || (await isPageRoot(fastify.db, m.id))) {
          return reply.status(404).send({ error: request.t('Not found') })
        }
        // A report goes to the server's moderators: a read-only look files none (as a moderator they handle the queue themselves).
        if (!actsBy(access, REPORT_HANDLING as Permission)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
        if (m.authorId === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't report your own message.") })
        if (!m.authorId) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('That account was deleted.') })
        // An encrypted message (0.9.2) is ciphertext here, and this version of Slandr opens none (1.0.0), so it isn't reported:
        // its sender can be, from their profile
        if (m.e2eeEpoch) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This message is encrypted, and this version of Slandr can’t report it. You can report the person who sent it.'), code: 'ENCRYPTION_UNAVAILABLE' })
        const [ch] = await fastify.db.select({ name: channels.name, isGroup: channels.isGroup }).from(channels).where(eq(channels.id, m.channelId)).limit(1)
        const [author] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, m.authorId)).limit(1)
        const serverId = access.channel.serverId
        // Kept in English, and (0.9.20) as a code beside it that's said in each reader's language (lib/reports.ts's reportWhere)
        const where = serverId ? `a message in #${ch.name}` : ch.isGroup ? 'a message in a group DM' : 'a message in a DM' // i18n-english: stored as it was, with whereKind
        const whereKind: ReportWhereKind = serverId ? 'channel' : ch.isGroup ? 'group' : 'dm'
        // A forward (0.9.11): what it forwarded is part of what's reported
        const [fwd] = await fastify.db.select({ authorName: messageForwards.authorName, content: messageForwards.content }).from(messageForwards).where(eq(messageForwards.messageId, m.id)).limit(1)
        if (fwd) m.content = [m.content, `Forwarded, from ${fwd.authorName}: ${fwd.content}`].filter(Boolean).join('\n') // i18n-english: kept in the report as it was
        const filed = await fileReport(fastify, {
          scope: serverId ? 'server' : 'instance', serverId, kind: 'message', reason, messageId: m.id, channelId: m.channelId, targetUserId: m.authorId,
          snapshot: { content: m.content, channelName: serverId ? ch.name : null, where, whereKind, authorName: author?.name, at: m.createdAt.toISOString() },
          reporter: { id: me, reason, details },
        })
        return reply.status(201).send({ to: await destination(filed) })
      }

      // A public server (0.9.10): to the instance's Admins, who decide what's listed.
      if (parsed.data.publicServerId) {
        const card = await publicServerCard(fastify.db, parsed.data.publicServerId, me)
        if (!card) return reply.status(404).send({ error: request.t('Not found') })
        const [s] = await fastify.db.select({ ownerId: servers.ownerId }).from(servers).where(eq(servers.id, card.id)).limit(1)
        if (s?.ownerId === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't report your own server.") })
        await fileReport(fastify, {
          scope: 'instance', serverId: card.id, kind: 'server', reason, targetUserId: null,
          snapshot: { name: card.name, content: card.description ?? '', where: 'a public server', whereKind: 'public-server' }, // i18n-english: stored as it was, with whereKind
          reporter: { id: me, reason, details },
        })
        return reply.status(201).send({ to: 'instance' })
      }
      const targetId = parsed.data.userId!
      if (targetId === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't report yourself.") })
      // As they were when reported: a profile can change afterwards (0.9.18). Their profile alone, never anything from a conversation
      const [target] = await fastify.db.select({ id: user.id, name: user.name, bio: user.bio, image: avatarOf(user) }).from(user).where(eq(user.id, targetId)).limit(1)
      let serverId: string | null = null
      if (parsed.data.serverId) {
        // Both in that server: it's that server's business.
        const inIt = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers)
          .where(and(eq(serverMembers.serverId, parsed.data.serverId), inArray(serverMembers.userId, [me, targetId])))
        if (!target || inIt.length !== 2) return reply.status(404).send({ error: request.t('Not found') })
        serverId = parsed.data.serverId
      } else if (!target || !(await linkedTo(fastify.db, me, targetId, { requests: true, blocks: true }))) {
        // Outside a server (0.9.18): only someone linked to them (a server or a conversation in common, friends, a friend
        // request or a block either way), and the same answer GET /api/users/:id gives anyone else, so it can't tell
        // whether an account exists
        return reply.status(404).send({ error: request.t('Not found') })
      }
      const at = new Date().toISOString()
      const filed = await fileReport(fastify, {
        scope: serverId ? 'server' : 'instance', serverId, kind: 'user', reason, targetUserId: targetId,
        snapshot: { name: target.name, bio: target.bio, image: target.image, at, where: target.name },
        profile: { name: target.name, bio: target.bio, image: target.image, at },
        reporter: { id: me, reason, details, clearNotes: parsed.data.clearNotes },
      })
      return reply.status(201).send({ to: await destination(filed) })
    },
  })

  /**
   * Reports as moderators see them. `viewer`: who is looking, and from which queue (0.9.18): people's report about the
   * viewer comes only to the Creator when nobody else can handle it, without who reported it or what they said
   * (`aboutYou`); one about someone else who handles the same queue says so (`aboutHandler`), since they can't see it.
   */
  async function describe(t: Translate, where: ReturnType<typeof and>, viewer: { id: string; queue: 'server' | 'instance' }): Promise<ReportView[]> {
    const rows = await fastify.db
      .select({ r: reports, serverName: servers.name, targetName: user.name })
      .from(reports)
      .leftJoin(servers, eq(servers.id, reports.serverId))
      .leftJoin(user, eq(user.id, reports.targetUserId))
      .where(where)
      .orderBy(desc(reports.createdAt))
      .limit(200)
    if (!rows.length) return []
    const ids = rows.map((x) => x.r.id)
    const who = await fastify.db
      .select({ reportId: reportReporters.reportId, id: user.id, name: user.name, reason: reportReporters.reason, details: reportReporters.details, at: reportReporters.createdAt, updatedAt: reportReporters.updatedAt, notes: reportReporters.notes, profile: reportReporters.profile })
      .from(reportReporters).innerJoin(user, eq(user.id, reportReporters.reporterId))
      .where(inArray(reportReporters.reportId, ids)).orderBy(reportReporters.createdAt)
    const stillThere = new Set((await fastify.db.select({ id: messages.id }).from(messages)
      .where(and(inArray(messages.id, rows.map((x) => x.r.messageId).filter((v): v is string => !!v).concat(['00000000-0000-0000-0000-000000000000'])), isNull(messages.deletedAt))))
      .map((m) => m.id))
    const joined = new Map((await fastify.db.select({ userId: serverMembers.userId, serverId: serverMembers.serverId, at: serverMembers.joinedAt }).from(serverMembers)
      .where(inArray(serverMembers.userId, rows.map((x) => x.r.targetUserId).filter((v): v is string => !!v).concat(['-']))))
      .map((j) => [`${j.serverId}:${j.userId}`, j.at.toISOString()]))
    // Who among those reported handles this queue themselves (an Admin; a moderator of that server)
    const handler = new Map<string, Promise<boolean>>()
    const handles = (userId: string, serverId: string | null) => {
      const k = `${viewer.queue === 'server' ? serverId : ''}:${userId}`
      if (!handler.has(k)) {
        handler.set(k, viewer.queue === 'server' && serverId
          ? handlesServer(userId, serverId)
          : getInstanceAccess(fastify.db, userId).then((a) => hasInstanceAccess(a, InstancePermissions.HANDLE_REPORTS)))
      }
      return handler.get(k)!
    }
    const aboutHandler = new Set<string>()
    for (const { r } of rows) if (r.targetUserId && r.targetUserId !== viewer.id && PEOPLES_KINDS.includes(r.kind) && (await handles(r.targetUserId, r.serverId))) aboutHandler.add(r.id)
    return rows.map(({ r, serverName, targetName }) => {
      const s = r.snapshot as Snapshot
      const hasMessage = r.kind !== 'user'
      const aboutYou = r.targetUserId === viewer.id && PEOPLES_KINDS.includes(r.kind)
      return {
        id: r.id, scope: r.scope as ReportView['scope'], serverId: r.serverId, serverName: serverName ?? null,
        kind: r.kind as ReportView['kind'], reason: r.reason, status: r.status as ReportView['status'], outcome: r.outcome as ReportView['outcome'],
        createdAt: r.createdAt.toISOString(), handledAt: r.handledAt?.toISOString() ?? null, passedUp: !!r.passedUpAt,
        target: r.targetUserId || s.name || s.authorName
          ? { id: r.targetUserId, name: targetName ?? s.authorName ?? s.name ?? t('Deleted account'), joinedAt: r.serverId && r.targetUserId ? joined.get(`${r.serverId}:${r.targetUserId}`) ?? null : null }
          : null,
        // A person (0.9.18): their profile as it was when first reported, for the Admins to judge it by
        ...(r.kind === 'user' && { profile: shownProfile({ name: s.name ?? targetName ?? t('Deleted account'), bio: s.bio ?? null, image: s.image ?? null, picture: s.picture ?? null, at: s.at ?? r.createdAt.toISOString() }) }),
        ...(aboutHandler.has(r.id) && { aboutHandler: true }),
        ...(aboutYou && { aboutYou: true }),
        message: hasMessage
          ? {
              id: r.messageId, channelId: r.channelId, channelName: s.channelName ?? null,
              // (in the reader's words, 0.9.20; `whereShort`: the queue's own, "in #general")
              where: s.where || s.whereKind ? reportWhere(t, s).full : (s.channelName ? `#${s.channelName}` : ''),
              whereShort: s.where || s.whereKind ? reportWhere(t, s).short : (s.channelName ? `#${s.channelName}` : ''),
              content: r.kind === 'spam' ? t(SPAM_WORDS[s.why === 'burst' || s.why === 'repeat' ? s.why : 'mentions'], { minutes: s.minutes ?? 10, content: (s.content ?? '').slice(0, 300) })
                : r.kind === 'filter' || r.kind === 'link' ? `${caughtText(t, r.kind, s)} “${(s.content ?? '').slice(0, 300)}”`
                : s.content ?? '',
              at: s.at ?? r.createdAt.toISOString(), stillThere: !!r.messageId && stillThere.has(r.messageId),
              ...(s.revealed && { revealed: true, context: s.context ?? [], ...(s.checked && { checked: s.checked }) }),
            }
          : null,
        // About the viewer: how many reported it and why, never who or what they said
        reporters: who.filter((w) => w.reportId === r.id).map((w) => (aboutYou
          ? { id: '', name: 'Someone', reason: w.reason, details: null, at: (w.updatedAt ?? w.at).toISOString() }
          : {
              id: w.id, name: w.name, reason: w.reason, details: w.details, at: (w.updatedAt ?? w.at).toISOString(),
              ...(r.kind === 'user' && { notes: w.notes.length ? w.notes : w.details ? [{ text: w.details, at: w.at.toISOString() }] : [] }),
              ...(r.kind === 'user' && w.profile && { profile: shownProfile(w.profile) }),
            })),
      }
    })
  }

  /**
   * A profile kept with a report, as it's sent (0.9.18): the report's copy of their picture at its own address (only
   * those handling the report can fetch it), a letter avatar as it was, a picture from elsewhere (a sign-in provider's)
   * as it was; an uploaded one the report has no copy of (it couldn't be kept) is left out, so their letter shows.
   */
  function shownProfile(p: ReporterProfile): ReportedProfile {
    const image = pictureUrl(p.picture) ?? (p.image && !p.image.startsWith('/media/') ? p.image : null)
    return { name: p.name, image, bio: p.bio, at: p.at }
  }

  /** What a filter or a link rule did with what it caught (0.9.12): refused, with a timeout or not, or let through. */
  function caughtText(t: Translate, kind: string, s: Snapshot) {
    const which = kind === 'link'
      ? (s.why === 'scam' || s.why === 'invite' || s.why === 'channel' ? s.why : 'other')
      : s.filter ? (s.pattern ? 'named' : 'nameOnly') : 'pattern'
    const [reported, refused, timedOut] = CAUGHT_WORDS[which]
    const values = { filter: s.filter, pattern: s.pattern }
    if (s.letThrough) return t(reported, values)
    return s.minutes ? t(timedOut, { ...values, length: spanText(s.minutes, t) }) : t(refused, values)
  }

  const statusOf = (q: unknown) => ((q as { status?: string })?.status === 'closed' ? 'closed' : 'open')

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/reports?status=open|closed (4.7)
  // For the server's moderators, with how many are open.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/servers/:serverId/reports', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId } = request.params
      const me = request.user!.id
      if (!(await handlesServer(me, serverId))) return reply.status(404).send({ error: request.t('Not found') })
      // Reports about you that nobody else here can see now go to the Admins (0.9.18)
      await rehomeReportsAboutHandlers(fastify, serverId, me)
      const status = statusOf(request.query)
      // Not people's report about yourself (0.9.18): one about the server's only moderator went to the Admins when filed
      const shown = and(eq(reports.scope, 'server'), eq(reports.serverId, serverId), await notAboutMe(me, async () => true))
      const list = await describe(request.t, and(shown, eq(reports.status, status)), { id: me, queue: 'server' })
      const [{ open }] = await fastify.db.select({ open: sql<number>`count(*)::int` }).from(reports).where(and(shown, eq(reports.status, 'open')))
      // What is held for this moderator to answer (0.9.12) counts beside Reports too.
      const [{ closed }] = await fastify.db.select({ closed: sql<number>`count(*)::int` }).from(reports).where(and(shown, eq(reports.status, 'closed')))
      // Held: messages waiting for you, and (0.9.18, part four) members who may belong to someone banned, with Ban members
      const access = await getServerAccess(fastify.db, me, serverId)
      const members = access ? (await matchCounts(fastify.db, new Map([[serverId, access]]))).get(serverId) ?? 0 : 0
      return reply.send({ reports: list, open, closed, held: (await heldCountFor(fastify, serverId, request.user!.id)) + members })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/reports?status=open|closed (6.12)
  // DMs, group DMs, profiles, and what servers passed on.
  // ----------------------------------------------------------------
  fastify.get('/instance/reports', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      if (!handlesInstance(request)) return reply.status(403).send({ error: request.t('Forbidden') })
      const status = statusOf(request.query)
      const me = request.user!.id
      // Not one about yourself (0.9.18), unless you're the Creator and nobody else can handle it
      const mine = and(or(eq(reports.scope, 'instance'), isNotNull(reports.passedUpAt)), await notAboutMe(me, async () => !request.user!.instance.isCreator || (await othersHandleInstanceReports(fastify, me))))
      const list = await describe(request.t, and(mine, eq(reports.status, status)), { id: me, queue: 'instance' })
      const [{ open }] = await fastify.db.select({ open: sql<number>`count(*)::int` }).from(reports).where(and(mine, eq(reports.status, 'open')))
      const [{ closed }] = await fastify.db.select({ closed: sql<number>`count(*)::int` }).from(reports).where(and(mine, eq(reports.status, 'closed')))
      // Flagged (0.9.18, part four): accounts on a device of one deactivated for abuse, for whoever manages users
      // and (0.9.21) the instance's bans for abuse up for review, on the same tab
      const flagged = hasInstanceAccess(request.user!.instance, InstancePermissions.MANAGE_USERS) ? await flaggedCount(fastify.db) + await instanceReviewCount(fastify.db) : 0
      return reply.send({ reports: list, open, closed, held: flagged })
    },
  })

  /**
   * People's reports about `me` are left out (0.9.18) unless `othersHandle` says nobody else can handle them: then they
   * show, as a report about you (describe leaves out who reported it and what they said). What filters catch stays.
   */
  async function notAboutMe(me: string, othersHandle: () => Promise<boolean>) {
    return (await othersHandle()) ? or(isNull(reports.targetUserId), ne(reports.targetUserId, me), notInArray(reports.kind, PEOPLES_KINDS)) : undefined
  }

  /** Who a report filed just now went to (0.9.18): the instance's Admins when it's theirs or was passed up to them. */
  async function destination(reportId: string): Promise<'server' | 'instance'> {
    const [r] = await fastify.db.select({ scope: reports.scope, passedUpAt: reports.passedUpAt }).from(reports).where(eq(reports.id, reportId)).limit(1)
    return r?.scope === 'server' && !r.passedUpAt ? 'server' : 'instance'
  }

  /** The report, if this person may handle it; otherwise the reply is sent. */
  async function handleable(request: FastifyRequest<{ Params: { reportId: string } }>, reply: FastifyReply) {
    const { reportId } = request.params
    if (!/^[0-9a-f-]{36}$/i.test(reportId)) { reply.status(404).send({ error: request.t('Not found') }); return null }
    const [r] = await fastify.db.select().from(reports).where(eq(reports.id, reportId)).limit(1)
    if (!r) { reply.status(404).send({ error: request.t('Not found') }); return null }
    const byServer = r.scope === 'server' && !!r.serverId && (await handlesServer(request.user!.id, r.serverId))
    const byInstance = (r.scope === 'instance' || !!r.passedUpAt) && handlesInstance(request)
    if (!byServer && !byInstance) { reply.status(404).send({ error: request.t('Not found') }); return null }
    // People's report about themselves (0.9.18): only the Creator, with nobody else to handle it; never in a server
    const me = request.user!.id
    if (r.targetUserId === me && PEOPLES_KINDS.includes(r.kind) && !(byInstance && (await onlyInstanceHandler(fastify, me)))) {
      reply.status(404).send({ error: request.t('Not found') })
      return null
    }
    return r
  }

  // ----------------------------------------------------------------
  // POST /api/reports/:reportId/resolve  { outcome: 'acted' | 'dismissed' }
  // Close it (the action itself is its own route and audit entry). Everyone
  // who reported it hears it was reviewed, and whether action was taken.
  // ----------------------------------------------------------------
  fastify.post<{ Params: { reportId: string } }>('/reports/:reportId/resolve', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const parsed = ResolveReportSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
      const r = await handleable(request, reply)
      if (!r) return
      if (r.status === 'closed') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Someone already handled this report.') })
      const [closed] = await fastify.db.update(reports)
        .set({ status: 'closed', outcome: parsed.data.outcome, handledById: request.user!.id, handledAt: new Date() })
        .where(and(eq(reports.id, r.id), eq(reports.status, 'open')))
        .returning({ id: reports.id })
      if (!closed) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Someone already handled this report.') })
      const s = r.snapshot as Snapshot
      const reporters = await fastify.db.select({ id: reportReporters.reporterId }).from(reportReporters).where(eq(reportReporters.reportId, r.id))
      for (const p of reporters) await notify(fastify, p.id, (t) => reviewedText(t, s, parsed.data.outcome))
      const entry = { actorId: request.user!.id, category: 'moderation' as const, action: 'report.resolve', targetUserId: r.targetUserId, details: { outcome: parsed.data.outcome, kind: r.kind, reason: r.reason, name: s.authorName ?? s.name } }
      if (r.serverId) await auditServer(fastify.db, { ...entry, serverId: r.serverId })
      else await audit(fastify.db, entry)
      reportsChanged(fastify, r.scope as 'server' | 'instance', r.serverId)
      if (r.passedUpAt) reportsChanged(fastify, 'instance', null)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/reports/:reportId/picture/<name>.webp (0.9.18)
  // A reported person's picture as the report kept it: only for those who
  // may handle the report, never the public /media address.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { reportId: string; name: string } }>('/reports/:reportId/picture/:name', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      if (!/^[a-f0-9]{32}\.webp$/.test(request.params.name)) return reply.status(404).send({ error: request.t('Not found') })
      const r = await handleable(request as unknown as FastifyRequest<{ Params: { reportId: string } }>, reply)
      if (!r) return reply
      try {
        const stream = await getStorage().get(`reports/${r.id}/${request.params.name}`)
        return reply.header('Content-Type', 'image/webp').header('Cache-Control', 'private, max-age=3600').header('X-Content-Type-Options', 'nosniff').send(stream)
      } catch {
        return reply.status(404).send({ error: request.t('Not found') })
      }
    },
  })

  // ----------------------------------------------------------------
  // GET /api/reports/where?userId=&serverId= | ?messageId= (0.9.18)
  // Where a report would go, for the dialog to say so beforehand: the
  // server's moderators, or the instance's Admins (a person or message
  // outside a server, or about the server's only moderator); and whether
  // it reaches the person reported (the Creator, with nobody else to
  // handle it). Who may ask: whoever could file it; anyone else, 404.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { userId?: string; serverId?: string; messageId?: string } }>('/reports/where', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const { userId, messageId } = request.query
      let serverId: string | null = null, targetId: string | null
      if (messageId && /^[0-9a-f-]{36}$/i.test(messageId)) {
        const [m] = await fastify.db.select({ channelId: messages.channelId, authorId: messages.authorId }).from(messages).where(and(eq(messages.id, messageId), isNull(messages.deletedAt))).limit(1)
        // As POST asks: a message you can read, and a report you may file (not a look-only view)
        const access = m && await getChannelAccess(fastify.db, me, m.channelId)
        if (!m || !access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) return reply.status(404).send({ error: request.t('Not found') })
        if (!actsBy(access, REPORT_HANDLING as Permission)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
        serverId = access.channel.serverId
        targetId = m.authorId
      } else if (userId) {
        const asked = request.query.serverId && /^[0-9a-f-]{36}$/i.test(request.query.serverId) ? request.query.serverId : null
        if (asked) {
          const inIt = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, asked), inArray(serverMembers.userId, [me, userId])))
          if (inIt.length !== 2) return reply.status(404).send({ error: request.t('Not found') })
          serverId = asked
        } else if (!(await linkedTo(fastify.db, me, userId, { requests: true, blocks: true }))) return reply.status(404).send({ error: request.t('Not found') })
        targetId = userId
      } else return reply.status(400).send({ error: request.t('Bad request') })
      if (!targetId || targetId === me) return reply.send({ to: serverId ? 'server' : 'instance', reachesThem: false })
      if (serverId && !(await onlyServerHandler(fastify, serverId, targetId))) return reply.send({ to: 'server', reachesThem: false })
      return reply.send({ to: 'instance', reachesThem: await onlyInstanceHandler(fastify, targetId) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/reports/about/:userId?serverId= (0.9.18)
  // Your own open report about someone, outside a server or in one: the
  // report dialog shows what you said before when you report them again.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { userId: string }; Querystring: { serverId?: string } }>('/reports/about/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const serverId = request.query.serverId && /^[0-9a-f-]{36}$/i.test(request.query.serverId) ? request.query.serverId : null
      const [row] = await fastify.db
        .select({ reason: reportReporters.reason, details: reportReporters.details, notes: reportReporters.notes, at: reportReporters.createdAt, updatedAt: reportReporters.updatedAt })
        .from(reportReporters).innerJoin(reports, eq(reports.id, reportReporters.reportId))
        .where(and(eq(reportReporters.reporterId, request.user!.id), eq(reports.status, 'open'), eq(reports.kind, 'user'), eq(reports.targetUserId, request.params.userId),
          serverId ? eq(reports.serverId, serverId) : isNull(reports.serverId)))
        .limit(1)
      const report: MyReportView | null = row
        ? { reason: row.reason, notes: row.notes.length ? row.notes : row.details ? [{ text: row.details, at: row.at.toISOString() }] : [], at: (row.updatedAt ?? row.at).toISOString() }
        : null
      return reply.send({ report })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/reports/:reportId/pass-up
  // A server's moderators hand one on to Instance admin (it stays in
  // their list, marked).
  // ----------------------------------------------------------------
  fastify.post<{ Params: { reportId: string } }>('/reports/:reportId/pass-up', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const r = await handleable(request, reply)
      if (!r) return
      if (r.scope !== 'server' || r.passedUpAt || r.status !== 'open') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This report is already with the Admins, or closed.') })
      await fastify.db.update(reports).set({ passedUpAt: new Date(), passedUpById: request.user!.id }).where(eq(reports.id, r.id))
      await auditServer(fastify.db, { actorId: request.user!.id, serverId: r.serverId!, category: 'moderation', action: 'report.pass-up', targetUserId: r.targetUserId, details: { kind: r.kind, reason: r.reason } })
      reportsChanged(fastify, 'server', r.serverId)
      reportsChanged(fastify, 'instance', null)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/notices: what you haven't been told yet (3.50), the
  // oldest 20, and how many more wait behind them (0.9.14).
  // POST /api/users/me/notices/seen  { ids } | { all: true }
  // all (0.9.14, Clear all): every one still waiting but a held message's,
  // which carries the only copy of the person's words.
  // ----------------------------------------------------------------
  fastify.get('/users/me/notices', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const waiting = and(eq(userNotices.userId, request.user!.id), isNull(userNotices.seenAt))
      const rows = await fastify.db.select().from(userNotices).where(waiting).orderBy(userNotices.createdAt).limit(20)
      const [{ count }] = rows.length < 20 ? [{ count: rows.length }] : await fastify.db.select({ count: sql<number>`count(*)::int` }).from(userNotices).where(waiting)
      // A held message that wasn't posted (0.9.12) comes with its text, so it isn't lost.
      const notices: UserNotice[] = rows.map((n) => ({ id: n.id, kind: n.kind as UserNotice['kind'], text: n.text, createdAt: n.createdAt.toISOString(), ...(n.kind === 'held' && n.data && { held: n.data as UserNotice['held'] }) }))
      return reply.send({ notices, more: count - rows.length })
    },
  })

  fastify.post('/users/me/notices/seen', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const body = request.body as { ids?: unknown; all?: unknown } | undefined
      if (body?.all === true) {
        await fastify.db.update(userNotices).set({ seenAt: new Date() })
          .where(and(eq(userNotices.userId, request.user!.id), isNull(userNotices.seenAt), ne(userNotices.kind, 'held')))
        return reply.status(204).send()
      }
      const ids = body?.ids
      if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string' && /^[0-9a-f-]{36}$/i.test(i))) return reply.status(400).send({ error: request.t('Bad request') })
      if (ids.length) {
        await fastify.db.update(userNotices).set({ seenAt: new Date() })
          .where(and(eq(userNotices.userId, request.user!.id), inArray(userNotices.id, ids as string[])))
      }
      return reply.status(204).send()
    },
  })
}

export default reportRoutes
