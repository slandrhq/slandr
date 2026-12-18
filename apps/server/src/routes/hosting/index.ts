import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, asc, count, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm'
import {
  AnswerHostRequestSchema, AskToHostSchema, HostingPreviewSchema, InstancePermissions, SocketEvents, UpdateHostingSchema, canGrantRole, canManageAccount, hasInstanceAccess,
  hostingSettingsOf, type HostChainView, type HostRequestView, type HostingAdminView, type HostingSettings, type MyHosting,
  issueWords, seesPrivateDetails,
  tk,
} from '@slandr/shared'
import { hostGrants, hostRequests, instanceRoles, instanceSettings, user } from '../../db/index.js'
import { requireAuth, requireInstanceAdmin, requirePerson } from '../../middleware/requireAuth.js'
import { builtinRoleId, getInstanceAccess } from '../../lib/instanceAccess.js'
import { audit } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { isNoEmail, notDemo } from '../../lib/demo.js'
import { config } from '../../config.js'
import {
  CHAIN_DEPTH, askConditionsFor, checkEarnedFor, earnedCandidates, earnedFor, emailHostNews, factsOf, grantOf, hostInviteAllowance, hostingChanged, hostingOf,
  conditionsWhere, grantRecordOf, hostsBelow, isPlainUser, makeHost, makeHostsMany, openHostRequests, runEarned, tellMine, usersOnly,
} from '../../lib/hosting.js'

const DAY = 86_400_000
const ALREADY_ANSWERED = tk('This request was already answered.')
// Every User, whatever they've done (New accounts start as Hosts reaching the Users already here)
const NO_CONDITIONS = { age: { on: false, days: 1 }, email: { on: false }, twoStep: { on: false }, clean: { on: false, days: 1 }, member: { on: false, days: 1 } }

/** A declined request's wait: when they may ask again (null: now). */
const againAt = (answeredAt: Date | null, waitDays: number) => (answeredAt && waitDays > 0 ? new Date(answeredAt.getTime() + waitDays * DAY) : null)

// ------------------------------------------------------------------
// /api/instance/hosting — Instance admin → Hosting (0.9.20). The four ways for Manage access; the requests for Manage
// users (who answers them) and Manage access (who sees them). Either opens the page; the other tab is read-only.
// ------------------------------------------------------------------
export const instanceHostingRoutes: FastifyPluginAsync = async (fastify) => {
  const ways = (r: FastifyRequest) => hasInstanceAccess(r.user!.instance, InstancePermissions.MANAGE_ACCESS)
  const answers = (r: FastifyRequest) => hasInstanceAccess(r.user!.instance, InstancePermissions.MANAGE_USERS)
  /** Either permission opens the page */
  async function either(request: FastifyRequest, reply: FastifyReply) {
    if (!ways(request) && !answers(request)) return reply.status(403).send({ error: request.t('Forbidden') })
  }
  async function needWays(request: FastifyRequest, reply: FastifyReply) {
    if (!ways(request)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Changing how people become Hosts needs Manage access.') })
  }
  async function needAnswers(request: FastifyRequest, reply: FastifyReply) {
    if (!answers(request)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Answering requests to host needs Manage users.') })
  }

  async function view(request: FastifyRequest): Promise<HostingAdminView> {
    const { settings, emailEnabled, defaultServerSlots } = await hostingOf(fastify.db)
    const hostId = await builtinRoleId(fastify.db, 'host')
    const userId = await builtinRoleId(fastify.db, 'user')
    const hosts = hostId ? await fastify.db
      .select({ how: hostGrants.how, byHost: hostGrants.byHostInvite, n: count() })
      .from(user).leftJoin(hostGrants, and(eq(hostGrants.userId, user.id), isNull(hostGrants.endedAt)))
      .where(and(eq(user.role, 'member'), eq(user.instanceRoleId, hostId), notDemo(user)))
      .groupBy(hostGrants.how, hostGrants.byHostInvite) : []
    const byHow = { admin: 0, adminInvite: 0, hostInvite: 0, request: 0, earned: 0, newAccount: 0 }
    for (const h of hosts) {
      if (h.how === 'invite') byHow[h.byHost ? 'hostInvite' : 'adminInvite'] += h.n
      else if (h.how === 'request') byHow.request += h.n
      else if (h.how === 'earned') byHow.earned += h.n
      else if (h.how === 'new-account') byHow.newAccount += h.n
      else byHow.admin += h.n
    }
    const [users] = await fastify.db.select({ n: count() }).from(user)
      .where(and(eq(user.role, 'member'), userId ? or(isNull(user.instanceRoleId), eq(user.instanceRoleId, userId)) : isNull(user.instanceRoleId), eq(user.isBot, false), eq(user.isWebhook, false), notDemo(user)))
    const [answerers] = await fastify.db.select({ n: count() }).from(user).leftJoin(instanceRoles, eq(instanceRoles.id, user.instanceRoleId))
      .where(and(isNull(user.deactivatedAt), or(eq(user.role, 'creator'), sql`(${instanceRoles.permissions} & ${InstancePermissions.MANAGE_USERS}) <> 0`)))
    // Earned's count: the grants still in force (a Host since taken away isn't counted)
    const [earned] = hostId ? await fastify.db.select({ n: count() }).from(hostGrants).innerJoin(user, eq(user.id, hostGrants.userId))
      .where(and(eq(hostGrants.how, 'earned'), isNull(hostGrants.endedAt), eq(user.instanceRoleId, hostId))) : []
    return {
      settings, hosts: hosts.reduce((a, h) => a + h.n, 0), byHow, users: users?.n ?? 0, answerers: answerers?.n ?? 0, open: await openHostRequests(fastify.db),
      earnedCount: earned?.n ?? 0, emailEnabled, defaultServerSlots, canChangeWays: ways(request), canAnswer: answers(request),
    }
  }

  // GET /api/instance/hosting → HostingAdminView
  fastify.get('/', { preHandler: [requireInstanceAdmin, either] }, async (request, reply) => reply.send(await view(request)))

  // PUT /api/instance/hosting { ask?, invite?, earned?, everyone?, makeUsersHosts? } → HostingAdminView, and (turning
  // Earned on) how many it made Hosts at once
  fastify.put('/', {
    preHandler: [requireInstanceAdmin, needWays],
    async handler(request, reply) {
      const parsed = UpdateHostingSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const body = parsed.data
      const before = (await hostingOf(fastify.db)).settings
      const after: HostingSettings = hostingSettingsOf({
        ask: { ...before.ask, ...body.ask },
        invite: { ...before.invite, ...body.invite },
        earned: { ...before.earned, ...(body.earned?.on !== undefined && { on: body.earned.on }), ...(body.earned?.conditions && { conditions: body.earned.conditions }) },
        everyone: { ...before.everyone, ...body.everyone },
      })
      await fastify.db.update(instanceSettings).set({ hosting: after as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
      const me = request.user!.id
      // Earned turned on, or its conditions changed while it's on (the page confirmed who meets them now): those who
      // meet them become Hosts at once, rather than at the night's check
      const made = { earned: 0, everyone: 0 }
      const conditionsChanged = JSON.stringify(before.earned.conditions) !== JSON.stringify(after.earned.conditions)
      if (after.earned.on && (!before.earned.on || conditionsChanged)) made.earned = (await runEarned(fastify)).length
      // New accounts start as Hosts turned on, with "Also make the Users here Hosts": all of them at once, each written down
      if (!before.everyone.on && after.everyone.on && body.makeUsersHosts) {
        const { emailEnabled } = await hostingOf(fastify.db)
        made.everyone = (await makeHostsMany(fastify, { conditions: NO_CONDITIONS, emailEnabled }, { how: 'admin', byId: me, actorId: me, details: { everyone: true } })).length
      }
      // Each way changed is its own entry, with what it was set to (and whom turning it on made Hosts)
      for (const way of ['ask', 'invite', 'earned', 'everyone'] as const) {
        if (JSON.stringify(before[way]) === JSON.stringify(after[way])) continue
        const turned = before[way].on !== after[way].on ? (after[way].on ? 'on' : 'off') : 'changed'
        const n = way === 'earned' || way === 'everyone' ? made[way] : 0
        await audit(fastify.db, { actorId: me, category: 'hosting', action: 'hosting.way', details: { way, turned, settings: after[way], was: before[way], ...(n && { madeHosts: n }) } })
      }
      const madeHosts = made.earned + made.everyone
      hostingChanged(fastify)
      // Every open tab asks for its own side again: whether it may ask, and what's left, follow the ways
      fastify.io.emit(SocketEvents.HOSTING_MINE, {})
      return reply.send({ ...(await view(request)), madeHosts })
    },
  })

  // POST /api/instance/hosting/preview { way: 'earned', conditions } | { way: 'everyone' } → who it would reach now
  fastify.post('/preview', {
    preHandler: [requireInstanceAdmin, needWays],
    async handler(request, reply) {
      const parsed = HostingPreviewSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { emailEnabled } = await hostingOf(fastify.db)
      const people = await earnedCandidates(fastify.db, parsed.data.way === 'everyone' ? NO_CONDITIONS : parsed.data.conditions, emailEnabled)
      return reply.send({ count: people.length, people: people.slice(0, 200) })
    },
  })

  // GET /api/instance/hosting/requests → { open (oldest first), answered (the last 50) }
  fastify.get('/requests', {
    preHandler: [requireInstanceAdmin, either],
    async handler(request, reply) {
      const { settings, emailEnabled } = await hostingOf(fastify.db)
      // (the asker's address to those who see emails: Manage users does, Manage access alone doesn't; 0.10.0 F9, S68)
      const emails = seesPrivateDetails(request.user!.instance)
      const answeredBy = sql<string | null>`(select name from "user" a where a.id = ${hostRequests.answeredById})`
      const rows = await fastify.db
        .select({ r: hostRequests, name: user.name, email: user.email, image: avatarOf(user), by: answeredBy })
        .from(hostRequests).innerJoin(user, eq(user.id, hostRequests.userId))
        .where(or(eq(hostRequests.status, 'open'), and(inArray(hostRequests.status, ['approved', 'declined', 'closed']), gte(hostRequests.answeredAt, new Date(Date.now() - 90 * DAY)))))
        .orderBy(asc(hostRequests.createdAt))
      const shape = async (x: (typeof rows)[number]): Promise<HostRequestView> => ({
        id: x.r.id, note: x.r.note, status: x.r.status, createdAt: x.r.createdAt.toISOString(),
        user: { id: x.r.userId, name: x.name, email: !emails || isNoEmail(x.email) ? null : x.email, image: x.image },
        answeredAt: x.r.answeredAt?.toISOString() ?? null, answeredBy: x.r.answeredById && x.by ? { id: x.r.answeredById, name: x.by } : null, reply: x.r.reply,
        againAt: x.r.status === 'declined' ? againAt(x.r.answeredAt, settings.ask.waitDays)?.toISOString() ?? null : null,
        closedReason: x.r.status === 'closed' ? x.r.closedReason ?? null : null,
        facts: x.r.status === 'open' ? await factsOf(fastify.db, x.r.userId, settings, emailEnabled) : { conditions: [], servers: 0 },
      })
      const open = await Promise.all(rows.filter((x) => x.r.status === 'open').map(shape))
      const answered = await Promise.all(rows.filter((x) => x.r.status !== 'open').sort((a, b) => b.r.answeredAt!.getTime() - a.r.answeredAt!.getTime()).slice(0, 50).map(shape))
      return reply.send({ open, answered })
    },
  })

  /** An open request and its asker, if the rank rule lets this Admin answer it (else the reply is sent). */
  async function answerable(request: FastifyRequest<{ Params: { requestId: string } }>, reply: FastifyReply) {
    const parsed = AnswerHostRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) { reply.status(400).send({ error: request.t('Validation failed'), message: request.t('A reply is 300 characters at most.') }); return null }
    if (!/^[0-9a-f-]{36}$/i.test(request.params.requestId)) { reply.status(404).send({ error: request.t('Not found') }); return null }
    const [row] = await fastify.db.select({ r: hostRequests, name: user.name }).from(hostRequests).innerJoin(user, eq(user.id, hostRequests.userId))
      .where(eq(hostRequests.id, request.params.requestId)).limit(1)
    if (!row) { reply.status(404).send({ error: request.t('Not found') }); return null }
    if (row.r.status !== 'open') { reply.status(409).send({ error: request.t('Conflict'), message: request.t(ALREADY_ANSWERED) }); return null }
    const target = await getInstanceAccess(fastify.db, row.r.userId)
    const hostRank = await fastify.db.select({ position: instanceRoles.position }).from(instanceRoles).where(eq(instanceRoles.builtin, 'host')).limit(1)
    const actor = request.user!.instance
    if (!target || !canManageAccount(actor, target) || !hostRank[0] || !canGrantRole(actor, hostRank[0].position)) {
      reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only someone who can give the Host role can answer this.') })
      return null
    }
    return { row: row.r, name: row.name, reply: parsed.data.reply || null }
  }

  // POST /api/instance/hosting/requests/:requestId/approve { reply? }: they become a Host at once (the default slots)
  fastify.post<{ Params: { requestId: string } }>('/requests/:requestId/approve', {
    preHandler: [requireInstanceAdmin, needAnswers],
    async handler(request, reply) {
      const found = await answerable(request, reply)
      if (!found) return
      const me = request.user!.id
      const outcome = await fastify.db.transaction(async (tx) => {
        const [claimed] = await tx.update(hostRequests).set({ status: 'approved', reply: found.reply, answeredById: me, answeredAt: new Date() })
          .where(and(eq(hostRequests.id, found.row.id), eq(hostRequests.status, 'open'))).returning({ id: hostRequests.id })
        if (!claimed) return 'answered' as const
        const made = await makeHost(tx, { userId: found.row.userId, how: 'request', byId: me, actorId: me, action: 'hosting.request.approve', details: { ...(found.reply && { reply: found.reply }) } })
        if (!made) throw Object.assign(new Error('not a user'), { notUser: true })
        return 'made' as const
      }).catch((err) => { if ((err as { notUser?: boolean }).notUser) return 'not-user' as const; throw err })
      if (outcome === 'answered') return reply.status(409).send({ error: request.t('Conflict'), message: request.t(ALREADY_ANSWERED) })
      if (outcome === 'not-user') {
        // Their rank changed since they asked: the request closes, saying why, and nothing else changes
        await fastify.db.update(hostRequests).set({ status: 'closed', closedReason: 'not-a-user', answeredAt: new Date() }).where(and(eq(hostRequests.id, found.row.id), eq(hostRequests.status, 'open')))
        hostingChanged(fastify)
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('{{name}} isn’t a User any more, so the request is closed.', { name: found.name }) })
      }
      hostingChanged(fastify)
      tellMine(fastify, found.row.userId)
      void emailHostNews(fastify, found.row.userId, 'approved', found.reply)
      return reply.send({ ok: true })
    },
  })

  // POST /api/instance/hosting/requests/:requestId/decline { reply? }: they may ask again after the wait
  fastify.post<{ Params: { requestId: string } }>('/requests/:requestId/decline', {
    preHandler: [requireInstanceAdmin, needAnswers],
    async handler(request, reply) {
      const found = await answerable(request, reply)
      if (!found) return
      const me = request.user!.id
      const at = new Date()
      const [claimed] = await fastify.db.update(hostRequests).set({ status: 'declined', reply: found.reply, answeredById: me, answeredAt: at })
        .where(and(eq(hostRequests.id, found.row.id), eq(hostRequests.status, 'open'))).returning({ id: hostRequests.id })
      if (!claimed) return reply.status(409).send({ error: request.t('Conflict'), message: request.t(ALREADY_ANSWERED) })
      const { settings } = await hostingOf(fastify.db)
      const again = againAt(at, settings.ask.waitDays)
      await audit(fastify.db, {
        actorId: me, category: 'hosting', action: 'hosting.request.decline', targetUserId: found.row.userId,
        details: { name: found.name, ...(found.reply && { reply: found.reply }), ...(again && { againAt: again.toISOString() }) },
      })
      hostingChanged(fastify)
      tellMine(fastify, found.row.userId)
      void emailHostNews(fastify, found.row.userId, 'declined', found.reply, again)
      return reply.send({ ok: true, againAt: again?.toISOString() ?? null })
    },
  })

  // POST /api/instance/hosting/test/earned-check (HOSTING_TEST_ENDPOINTS=on, outside production): Earned's daily check,
  // now, so the suites needn't wait a day
  if (config.HOSTING_TEST_ENDPOINTS === 'on') {
    fastify.post('/test/earned-check', { preHandler: [requireInstanceAdmin, needWays] }, async (_request, reply) => {
      const made = await runEarned(fastify)
      return reply.send({ made: made.map((m) => m.id) })
    })
  }
}

// ------------------------------------------------------------------
// GET /api/instance/users/:userId/hosting-chain — a Host's chain (Users, "made N"): up to whoever made them, down to
// the Hosts their invites made (and theirs, when one generation only is off).
// ------------------------------------------------------------------
export const hostChainRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get<{ Params: { userId: string } }>('/users/:userId/hosting-chain', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const id = request.params.userId
      const people = async (ids: string[]) => ids.length
        ? fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user), role: user.role, roleName: instanceRoles.name }).from(user)
          .leftJoin(instanceRoles, eq(instanceRoles.id, user.instanceRoleId)).where(inArray(user.id, ids))
        : []
      const [me] = await people([id])
      if (!me) return reply.status(404).send({ error: request.t('Not found') })
      const mine = await grantOf(fastify.db, id)
      // Up: whoever made them a Host by invite, and how they became one in turn, until the Admin or the Creator who
      // started it (their grant isn't an invite's, or they have none). Each step reads the grant whether it's still in
      // force or Host was taken away since: the chain is how it started, all the way up
      const up: HostChainView['up'] = []
      const climbed = new Set([id])
      const own = mine ?? await grantRecordOf(fastify.db, id)
      let at = own?.how === 'invite' ? own.byId : null
      for (let i = 0; at && !climbed.has(at) && i < CHAIN_DEPTH; i++) {
        climbed.add(at)
        const [p] = await people([at])
        if (!p) { at = null; break }
        const g = await grantRecordOf(fastify.db, at)
        up.unshift({ id: p.id, name: p.name, image: p.image, rank: p.role === 'creator' ? 'Creator' : p.roleName ?? 'User', how: g?.how ?? null, at: g?.at?.toISOString() ?? null })
        at = g?.how === 'invite' ? g.byId : null
      }
      const upCut = !!at && !climbed.has(at)
      // Down: the Hosts their invites made who still hold it, level by level; and whom taking Host away would reach,
      // from the same function the take uses (one generation only: their own; off: everyone below)
      const { settings } = await hostingOf(fastify.db)
      const all = await hostsBelow(fastify.db, id, true)
      const take = settings.invite.oneGeneration ? await hostsBelow(fastify.db, id, false) : all
      const allowance = await hostInviteAllowance(fastify.db, id)
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send({
        up, upCut, down: all.people, downCut: all.cut, takeReaches: take.people, takeCut: take.cut, oneGeneration: settings.invite.oneGeneration,
        me: { id: me.id, name: me.name, image: me.image, how: mine?.how ?? null, at: mine?.at?.toISOString() ?? null },
        left: allowance.unlimited || allowance.why === 'off' || allowance.why === 'generation' ? null : allowance.perMonth - allowance.used,
      } satisfies HostChainView)
    },
  })
}

// ------------------------------------------------------------------
// /api/users/me/hosting — your own side: the ways open to you, your request, Earned's conditions with your progress,
// how you became a Host, your host invites this month, and what the Dashboard's line says once.
// ------------------------------------------------------------------
export const myHostingRoutes: FastifyPluginAsync = async (fastify) => {
  async function mine(userId: string): Promise<MyHosting> {
    const { settings, emailEnabled } = await hostingOf(fastify.db)
    const access = await getInstanceAccess(fastify.db, userId)
    const plain = await isPlainUser(fastify.db, userId)
    const hostId = await builtinRoleId(fastify.db, 'host')
    const rank: MyHosting['rank'] = plain ? 'user' : access && !access.isCreator && access.role?.id === hostId ? 'host' : 'other'
    // The latest request: one withdrawn or closed is gone (and leaves no wait), one declined waits out the decline
    const [latest] = await fastify.db.select().from(hostRequests).where(eq(hostRequests.userId, userId)).orderBy(desc(hostRequests.createdAt)).limit(1)
    const last = latest?.status === 'withdrawn' || latest?.status === 'closed' ? undefined : latest
    const declinedUntil = last?.status === 'declined' ? againAt(last.answeredAt, settings.ask.waitDays) : null
    const waiting = declinedUntil && declinedUntil.getTime() > Date.now() ? declinedUntil : null
    const request = last && (last.status === 'open' || rank === 'user' || last.status === 'approved')
      ? { id: last.id, note: last.note, status: last.status, createdAt: last.createdAt.toISOString(), answeredAt: last.answeredAt?.toISOString() ?? null, reply: last.reply, againAt: waiting?.toISOString() ?? null }
      : null
    const grant = rank === 'host' ? await grantOf(fastify.db, userId) : null
    const [by] = grant?.byId ? await fastify.db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, grant.byId)).limit(1) : []
    const earned = plain && settings.earned.on ? await earnedFor(fastify.db, userId, settings, emailEnabled) : null
    // Who can ask is "only people who meet conditions": theirs, with your progress (the same that lets you ask)
    const askConditions = plain && settings.ask.on ? await askConditionsFor(fastify.db, userId, settings, emailEnabled) : null
    // The line, once: a request answered (yes or no) or Host earned, not yet shown
    let news: MyHosting['news'] = null
    if (grant && !grant.seenAt && (grant.how === 'request' || grant.how === 'earned') && grant.at) {
      const why = grant.how === 'earned' ? await earnedFor(fastify.db, userId, { ...settings, earned: { ...settings.earned, on: true } }, emailEnabled) : null
      // Why? lists the conditions as they met them that day, each held (what has changed since doesn't undo it)
      news = { kind: grant.how === 'earned' ? 'earned' : 'approved', at: grant.at.toISOString(), reply: grant.how === 'request' ? last?.status === 'approved' ? last.reply : null : null, againAt: null, conditions: why ? why.conditions.map((c) => ({ ...c, ok: true })) : null }
    } else if (rank === 'user' && last?.status === 'declined' && !last.seenAt && last.answeredAt) {
      news = { kind: 'declined', at: last.answeredAt.toISOString(), reply: last.reply, againAt: waiting?.toISOString() ?? null, conditions: null }
    }
    return {
      rank,
      ways: { ask: settings.ask.on, invite: settings.invite.on, earned: settings.earned.on, everyone: settings.everyone.on },
      request,
      canAsk: rank === 'user' && settings.ask.on && last?.status !== 'open' && !waiting && (!askConditions || askConditions.left === 0),
      askConditions,
      earned,
      made: grant ? { how: grant.how, by: by ?? null, byHost: grant.byHostInvite, at: grant.at?.toISOString() ?? null, made: 0, ended: null } : null,
      invites: await hostInviteAllowance(fastify.db, userId, access),
      news,
    }
  }

  // GET /api/users/me/hosting[?check=1] → MyHosting. With check (the + pressed, Create a server about to open):
  // Earned is checked for you first
  fastify.get<{ Querystring: { check?: string } }>('/me/hosting', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      if (request.query.check && await checkEarnedFor(fastify, request.user!.id)) request.log.info('earned Host on asking')
      return reply.send(await mine(request.user!.id))
    },
  })

  // POST /api/users/me/hosting/request { note }: Ask to host a server (one open at a time; not during a decline's wait)
  fastify.post('/me/hosting/request', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const parsed = AskToHostSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('A note is 300 characters at most.') })
      const me = request.user!.id
      // Why they can't ask now, or null
      const refusal = (now: MyHosting) => {
        if (!now.ways.ask) return reply.status(403).send({ error: request.t('Forbidden'), code: 'ASK_OFF', message: request.t('Asking to host servers is off on this instance.') })
        if (now.rank !== 'user') return reply.status(409).send({ error: request.t('Conflict'), code: 'NOT_A_USER', message: now.rank === 'host' ? request.t('You can host servers already.') : request.t('Your rank isn’t one the ways reach. Ask an Admin.') })
        if (now.request?.status === 'open') return reply.status(409).send({ error: request.t('Conflict'), code: 'ALREADY_ASKED', message: request.t('You’ve asked already. One request at a time.') })
        if (now.request?.againAt) return reply.status(409).send({ error: request.t('Conflict'), code: 'WAIT', message: request.t('You can’t ask again yet.'), againAt: now.request.againAt })
        // Who can ask: only people who meet the conditions the Admin picked, when that's set (one open request a person
        // and the wait after a decline keep the queue in hand; an Admin who gets too many turns Ask off)
        if (now.askConditions && now.askConditions.left > 0) {
          return reply.status(403).send({ error: request.t('Forbidden'), code: 'NOT_QUALIFIED', message: request.t('You can ask once you meet {{count}} more conditions. See Profile.', { count: now.askConditions.left, defaultValue_one: 'You can ask once you meet one more condition. See Profile.' }) })
        }
        return null
      }
      const before = refusal(await mine(me))
      if (before) return before
      try {
        // Written only while it all still holds, in the one statement: Ask on, a plain User, and (who can ask set to
        // conditions) qualified now, so a rank or a setting changed a moment ago can't let a request through
        const { settings, emailEnabled } = await hostingOf(fastify.db)
        const qualifies = settings.ask.who === 'conditions' ? conditionsWhere(settings.ask.conditions, emailEnabled) : sql`true`
        const askOn = sql`coalesce((select (${instanceSettings.hosting} -> 'ask' ->> 'on')::boolean from ${instanceSettings} where ${instanceSettings.id} = 1), false)`
        const made = await fastify.db.execute<{ id: string }>(sql`
          insert into ${hostRequests} (user_id, note)
          select ${user.id}, ${parsed.data.note} from ${user}
          where ${user.id} = ${me} and ${await usersOnly(fastify.db)} and ${qualifies} and ${askOn}
          returning id`)
        const id = made.rows[0]?.id
        if (!id) return refusal(await mine(me)) ?? reply.status(409).send({ error: request.t('Conflict'), code: 'CHANGED', message: request.t('Something changed as you asked. Try again.') })
        hostingChanged(fastify)
        tellMine(fastify, me)
        return reply.status(201).send({ id, hosting: await mine(me) })
      } catch (err) {
        if ((err as { code?: string; cause?: { code?: string } }).code === '23505' || (err as { cause?: { code?: string } }).cause?.code === '23505') {
          return reply.status(409).send({ error: request.t('Conflict'), code: 'ALREADY_ASKED', message: request.t('You’ve asked already. One request at a time.') })
        }
        throw err
      }
    },
  })

  // DELETE /api/users/me/hosting/request: withdraw the open one (no wait after it)
  fastify.delete('/me/hosting/request', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const me = request.user!.id
      const [gone] = await fastify.db.update(hostRequests).set({ status: 'withdrawn' })
        .where(and(eq(hostRequests.userId, me), eq(hostRequests.status, 'open'))).returning({ id: hostRequests.id })
      if (!gone) return reply.status(404).send({ error: request.t('Not found'), message: request.t('You have no open request.') })
      hostingChanged(fastify)
      tellMine(fastify, me)
      return reply.send({ hosting: await mine(me) })
    },
  })

  // POST /api/users/me/hosting/seen: the Dashboard's line said it
  fastify.post('/me/hosting/seen', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const me = request.user!.id
      const now = new Date()
      await fastify.db.update(hostGrants).set({ seenAt: now }).where(and(eq(hostGrants.userId, me), isNull(hostGrants.seenAt)))
      await fastify.db.update(hostRequests).set({ seenAt: now }).where(and(eq(hostRequests.userId, me), eq(hostRequests.status, 'declined'), isNull(hostRequests.seenAt)))
      return reply.status(204).send()
    },
  })
}

