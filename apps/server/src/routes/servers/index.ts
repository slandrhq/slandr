import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { refreshCard } from '../../lib/serverCard.js'
import { eq, and, gt, sql } from 'drizzle-orm'
import { mentionsYouSql, unreadNewsSql } from '../../lib/unreadMentions.js'
import { setUpCategories } from '../../lib/categories.js'
import { CreateServerSchema, UpdateServerSchema, Permissions, DEFAULT_PERMISSIONS, DEFAULT_ROLES, SocketEvents, issueWords } from '@slandr/shared'
import { adminViews, servers, roles, serverMembers, memberRoles, channels } from '../../db/index.js'
import { requireAuth, requireNotDemo, requirePerson } from '../../middleware/requireAuth.js'
import { requireMember, requireMembership, requireOwner, requirePermission } from '../../middleware/serverAccess.js'
import { adminViewStands, effectivePermissions } from '../../lib/access.js'
import { noSlotMessage, serverAllowance } from '../../lib/ownership.js'
import { checkEarnedFor } from '../../lib/hosting.js'

import { serverRoom, syncServerRoom, userRoom } from '../../socket/handlers/presence.js'
import { VERIFY_TO_CREATE, mustVerifyToCreate, verificationMode } from '../../lib/verification.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { announceLeft, deleteMembership } from '../../lib/membership.js'
import { locksFor, refuseLocked } from '../../lib/locks.js'
import { channelPeopleCeiling, talkingCeiling } from '../../lib/talk.js'
import { auditServer } from '../../lib/audit.js'
import { deleteServer } from '../../lib/servers.js'
import { listMembers, parseMemberQuery } from '../../lib/members.js'
import { allowed, limitKeyOf, namedLimitsOn, rateLimit, tooMany } from '../../lib/rateLimit.js'
import { isModerator, nameRefusal } from '../../lib/safety.js'
import { markServerRead, readsChanged } from '../../lib/reads.js'
import { countedMembersSql } from '../../lib/demo.js'
import { memberServerColumns, memberServerView } from '../../lib/serverView.js'

const serverRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/servers
  // Create a new server. The creator is automatically made owner and
  // receives a default @everyone role with DEFAULT_PERMISSIONS, and a
  // #chat text channel is created.
  //
  // All inserts run in a transaction — if any step fails (e.g.
  // a DB constraint), the whole thing rolls back so you never end up
  // with a server that has no membership or no default role.
  // ----------------------------------------------------------------
  fastify.post('/', {
    // Not a bot, nor a demo account (0.9.19)
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('createServer')],
    async handler(request, reply) {
      const result = CreateServerSchema.safeParse(request.body)
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }

      const { name, description, iconColor, iconLabel } = result.data
      const userId = request.user!.id
      if (await mustVerifyToCreate(fastify.db, userId)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(VERIFY_TO_CREATE), code: 'EMAIL_UNVERIFIED' })
      }

      // Earned automatically (0.9.20) is checked when someone tries to make a server: a User who meets its conditions
      // becomes a Host now, and this goes on
      await checkEarnedFor(fastify, userId)

      // Only Hosts (up to their slots), Admins and the Creator own servers.
      const created = await fastify.db.transaction(async (tx) => {
        const allowance = await serverAllowance(tx, userId, { lock: true })
        if (!allowance.free) return { denied: noSlotMessage(allowance.limit, allowance.owned, request.t) }

        // 1. Create the server row.
        const [newServer] = await tx
          .insert(servers)
          .values({ name, description: description ?? null, ownerId: userId, iconColor: iconColor ?? null, iconLabel: iconLabel ?? null })
          .returning()

        // 2. Create the default @everyone role.
        //    DEFAULT_PERMISSIONS is VIEW_CHANNEL | SEND_MESSAGES | READ_HISTORY |
        //    ATTACH_FILES | CONNECT_VOICE | SPEAK — sensible baseline for all members.

        const [everyoneRole] = await tx
          .insert(roles)
          .values({
            serverId: newServer.id,
            name: '@everyone',
            permissions: DEFAULT_PERMISSIONS,
            position: 0,
          })
          .returning()

        //    Plus the Provost and the Proctor above it, each marked as
        //    seeded (0.9.21). The creator holds neither: as owner (the
        //    Principal) they outrank every role.
        await tx.insert(roles).values(DEFAULT_ROLES.map((r) => ({ ...r, serverId: newServer.id })))

        // 3. Add creator to server_members.
        await tx
          .insert(serverMembers)
          .values({ serverId: newServer.id, userId })

        // 4. Assign the @everyone role to the creator.
        await tx
          .insert(memberRoles)
          .values({ userId, serverId: newServer.id, roleId: everyoneRole.id })

        // 5. Create a default #chat channel so the client has somewhere
        //    to land right after creating the server, in the default
        //    categories (0.7.5). It was #general until 0.9.6; servers made
        //    before then keep theirs.
        const [firstChannel] = await tx
          .insert(channels)
          .values({ serverId: newServer.id, name: 'chat', type: 'text', position: 0 })
          .returning({ id: channels.id })
        await setUpCategories(tx, newServer.id)

        return { server: newServer, defaultChannelId: firstChannel.id }
      })
      if ('denied' in created) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: created.denied })
      }
      const { server, defaultChannelId } = created
      await auditServer(fastify.db, { actorId: userId, serverId: server.id, category: 'servers', action: 'server.create' })

      syncServerRoom(fastify.io, userId, server.id, true)
      // Your other tabs and devices hear of it (1.0.1): your servers in your order, as a saved order tells them, which
      // loads the list
      const order = await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, userId))
        .orderBy(sql`${serverMembers.position} asc nulls last`, serverMembers.joinedAt)
      fastify.io.to(userRoom(userId)).emit(SocketEvents.SERVERS_ORDER, { serverIds: order.map((m) => m.serverId) })
      return reply.status(201).send({ server, defaultChannelId })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers
  // List all servers the current user is a member of.
  // Joins through server_members so the user only sees their own servers.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const userId = request.user!.id

      // Unread news in a channel you can see, and the part of it that mentions
      // you (0.7.5): lib/unreadMentions.ts, which Home's list of mentions asks too.
      const here = { server: sql`${servers.id}`, owner: sql`${servers.ownerId}`, joined: sql`${serverMembers.joinedAt}` }
      const news = unreadNewsSql(userId, here)
      const mentionsYou = mentionsYouSql(userId, here.server)
      const rows = await fastify.db
        .select({
          id: servers.id,
          name: servers.name,
          description: servers.description,
          iconUrl: servers.iconUrl,
          iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
          ownerId: servers.ownerId,
          // What it calls its owner (0.9.20): null is "Principal", in each person's language
          ownerTitle: servers.ownerTitle,
          createdAt: servers.createdAt,
          requireVerifiedEmail: servers.requireVerifiedEmail,
          // Its banner, and whether it heads the channel list (0.9.18)
          bannerUrl: servers.bannerUrl, bannerInApp: servers.bannerInApp, bannerDesign: servers.bannerDesign,
          // A demo server (0.9.19): the Demo tag beside its name, and the help channel its demo accounts' cards point to
          demoAt: servers.demoAt, demoHelpChannelId: servers.demoHelpChannelId,
          // For Home's servers (2.1): how many are in it, your highest role,
          // whether any channel you can see is unread, and how many
          // messages there mention you (the count on Home's rail).
          // Demo accounts (0.9.19) left out, as in every count
          memberCount: countedMembersSql(servers.id),
          myRole: sql<string | null>`(select r.name from member_roles mr join roles r on r.id = mr.role_id where mr.user_id = ${userId} and mr.server_id = ${servers.id} and r.position > 0 order by r.position desc limit 1)`,
          unread: sql<boolean>`exists (select 1 from channels c join messages m on m.channel_id = c.id where ${news})`,
          mentions: sql<number>`(select count(*)::int from channels c join messages m on m.channel_id = c.id where ${news} and ${mentionsYou})`,
        })
        .from(serverMembers)
        .innerJoin(servers, eq(serverMembers.serverId, servers.id))
        .where(eq(serverMembers.userId, userId))
        // In your order (0.7.7); servers joined since go at the end, oldest first.
        .orderBy(sql`${serverMembers.position} asc nulls last`, serverMembers.joinedAt)

      // Servers you're looking into as an instance Admin (6.3), marked.
      const viewing = await fastify.db
        .select({
          id: servers.id, name: servers.name, description: servers.description, iconUrl: servers.iconUrl,
          iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
          ownerId: servers.ownerId, ownerTitle: servers.ownerTitle, createdAt: servers.createdAt, requireVerifiedEmail: servers.requireVerifiedEmail,
          bannerUrl: servers.bannerUrl, bannerInApp: servers.bannerInApp, bannerDesign: servers.bannerDesign, demoAt: servers.demoAt, demoHelpChannelId: servers.demoHelpChannelId,
          adminView: adminViews.mode, expiresAt: adminViews.expiresAt,
        })
        .from(adminViews)
        .innerJoin(servers, eq(adminViews.serverId, servers.id))
        .where(and(eq(adminViews.userId, userId), gt(adminViews.expiresAt, new Date())))
      const mine = new Set(rows.map((r) => r.id))
      // Only the looks that still stand: one whose permission was taken away opens nothing, so it isn't listed.
      const standing = viewing
        .filter((v) => !mine.has(v.id) && adminViewStands({ mode: v.adminView, expiresAt: v.expiresAt }, request.user!.instance))
        .map(({ expiresAt: _, ...v }) => v)
      return reply.send({ servers: [...rows, ...standing] })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId
  // Get a single server. requireMember ensures only members can see it,
  // and returns 404 (not 403) for non-members to avoid confirming existence.
  // What a member sees of it (0.9.18, part five): the fields GET /api/servers
  // gives each (without the counts), and to moderators (who read the safety page) where it stands:
  // a lockdown, a raid, the new-member wait and the spam limits. Until then
  // every member got the whole row, the link rules and the raid numbers too.
  // ----------------------------------------------------------------
  fastify.get('/:serverId', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const moderates = isModerator(request.serverAccess!)

      const [server] = await fastify.db
        .select({
          ...memberServerColumns,
          ...(moderates && {
            lockedDownAt: servers.lockedDownAt, lockedDownUntil: servers.lockedDownUntil, raidAt: servers.raidAt, raidCount: servers.raidCount,
            newMemberWaitMinutes: servers.newMemberWaitMinutes, newMemberNeedsEmail: servers.newMemberNeedsEmail, spamLimits: servers.spamLimits,
          }),
        })
        .from(servers)
        .where(eq(servers.id, serverId))
        .limit(1)

      // requireMember already verified membership so a missing row here
      // means a race condition / data integrity issue — 404 is still correct.
      if (!server) {
        return reply.status(404).send({ error: request.t('Not found') })
      }

      return reply.send({ server })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/me
  // What you can do here, so the client shows only the controls that work.
  // ----------------------------------------------------------------
  fastify.get('/:serverId/me', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const access = request.serverAccess!
      const { serverId } = request.params as { serverId: string }
      return reply.send({
        isOwner: access.isOwner,
        permissions: effectivePermissions(access),
        // Infinity doesn't survive JSON; null means "outranks every role".
        rank: access.isOwner ? null : access.rank,
        adminView: access.adminView ?? null,
        // Settings locked by an instance Admin (0.9.0): the settings pages show them
        locks: await locksFor(fastify.db, serverId),
        // People talking at once (0.9.18, part seven): the instance's ceiling for one channel, which a channel's own stays under
        talkingCeiling: await talkingCeiling(fastify.db),
        // People in one call (0.9.18, slice 7b): the instance's ceiling for any one call, which a channel's own stays under
        channelPeopleCeiling: await channelPeopleCeiling(fastify.db),
      })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId
  // Update server name/description/iconUrl.
  // requirePermission(MANAGE_SERVER) — any member with that bit can edit,
  // not just the owner. This is consistent with how Discord works and means
  // you can promote trusted admins without transferring ownership.
  // ----------------------------------------------------------------
  fastify.patch('/:serverId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_SERVER)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }

      const result = UpdateServerSchema.safeParse(request.body)
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }

      // Settings locked by an instance Admin (0.9.0)
      const locks = await locksFor(fastify.db, serverId)
      const [before] = await fastify.db.select({ name: servers.name, public: servers.public }).from(servers).where(eq(servers.id, serverId)).limit(1)
      // A locked name refuses only a change to it (0.9.18): a save that sends the name it already has goes through
      if (result.data.name !== undefined && result.data.name !== before?.name && locks.name) return refuseLocked(request, reply, locks.name, 'name')
      if ((result.data.iconColor !== undefined || result.data.iconLabel !== undefined || result.data.iconStyle !== undefined) && locks.icon) return refuseLocked(request, reply, locks.icon, 'icon')
      // A banner made here (0.9.21): the icon's lock covers it, as it does an uploaded one; its line of text is read by
      // the server's filters (and the instance's), as a name is
      if (result.data.bannerDesign !== undefined && locks.icon) return refuseLocked(request, reply, locks.icon, 'iconAndBanner')
      if (result.data.bannerDesign?.text) {
        const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [result.data.bannerDesign.text], what: 'banner', t: request.t })
        if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      }
      // The per-server switch only exists while the instance lets servers
      // require verification.
      if (result.data.requireVerifiedEmail !== undefined && verificationMode(await getInstanceSettings(fastify.db)) !== 'servers') {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t("This instance doesn't let servers require a verified email.") })
      }

      // Build update object from only the fields that were actually sent.
      // Drizzle won't update columns that aren't in the values object, so
      // we don't need to worry about accidentally nulling fields. The schema
      // leaves out what isn't the server's to change (0.9.19: a demo server's
      // mark and help channel are Instance admin's), so a body sending them
      // changes nothing.
      const updates: Partial<typeof result.data & { updatedAt: Date }> = {
        ...result.data,
        updatedAt: new Date(),
      }

      // Search and sharing (0.9.18) is a public server's: one that isn't has no page for it to describe
      const { searchTitle, searchDescription, searchHidden } = result.data
      if ((searchTitle !== undefined || searchDescription !== undefined || searchHidden !== undefined) && !before?.public) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Search and sharing is only for public servers: this one has no page of its own yet.') })
      }
      const [updated] = await fastify.db
        .update(servers)
        .set(updates)
        .where(eq(servers.id, serverId))
        .returning()
      if (before && updated.name !== before.name) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.rename', details: { from: before.name, to: updated.name } })
      }
      if (searchTitle !== undefined || searchDescription !== undefined || searchHidden !== undefined) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.search', details: { server: updated.name, ...(searchHidden !== undefined && { hidden: searchHidden }) } })
      }

      // (to every member: their columns only, 0.10.0 F9a; the whole row is the editor's answer)
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(updated) })
      // Its name or icon changed: the card it draws itself is drawn again (lib/serverCard.ts compares what it shows)
      void refreshCard(fastify.db, serverId, fastify.log)
      return reply.send({ server: updated })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId
  // Hard delete. requireOwner — only the owner can delete, even admins
  // with ADMINISTRATOR permission cannot. This is an intentional UX
  // guardrail; deleting a server is irreversible.
  //
  // The DB schema uses onDelete: 'cascade' on all child tables (roles,
  // serverMembers, channels, messages) so the single delete here cleans
  // up everything.
  // ----------------------------------------------------------------
  fastify.delete('/:serverId', {
    preHandler: [requireAuth, requireOwner],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }

      await deleteServer(fastify, serverId, request.user!.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/read
  // Mark as read for the whole server (0.9.18): every channel you can see
  // there, the threads you follow in them and the pages that changed, in
  // one go (lib/reads.ts). Your devices are told. → { channelIds } (the
  // channels whose place moved)
  // ----------------------------------------------------------------
  fastify.post('/:serverId/read', {
    preHandler: [requireAuth, requireMembership, rateLimit('readMarks')],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const me = request.user!.id
      const channelIds = await markServerRead(fastify.db, me, serverId, request.serverAccess!)
      readsChanged(fastify, me, { kind: 'read', serverId, channelIds, threads: true })
      return reply.send({ channelIds })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/leave
  // Leave a server. Owners cannot leave — they must delete or transfer
  // first. Without this guard, a server could end up ownerless.
  // ----------------------------------------------------------------
  fastify.delete('/:serverId/leave', {
    preHandler: [requireAuth, requireMembership],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const userId = request.user!.id

      // Check ownership before allowing leave.
      const [server] = await fastify.db
        .select({ ownerId: servers.ownerId })
        .from(servers)
        .where(eq(servers.id, serverId))
        .limit(1)

      if (server?.ownerId === userId) {
        return reply.status(400).send({
          error: request.t('Owners cannot leave. Transfer ownership or delete the server first.'),
        })
      }

      await fastify.db.transaction((tx) => deleteMembership(tx, userId, serverId))
      await announceLeft(fastify, userId, serverId, 'left')
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/members
  // A server's members: the first page in the members panel's order (the
  // Principal, then by top role, then by name; at most 500), or filtered
  // (0.9.0): ?ids=a,b,c for the app's people cache (up to 100), ?q= for a
  // name search (up to 25), ?roleId= (a role, none or master),
  // ?channelId= (only who can see a private channel), ?online=1|0, and
  // ?after=<next>&limit= to page on. Basic info only; no emails.
  // ----------------------------------------------------------------
  fastify.get('/:serverId/members', {
    // (a member first, so a server id that isn't theirs never makes a limit's key)
    // (named, 0.10.0 K2: the route inventory lists each guard by its name)
    preHandler: [requireAuth, requireMember, async function memberListLimit(this: FastifyInstance, request: FastifyRequest, reply: FastifyReply) {
      // Each person's lists of each server (0.10.0), the by-id batches apart from the lists: someone with several tabs on
      // one server is counted there, and their other servers on their own; their lists across every server together too
      if (!namedLimitsOn) return
      const account = limitKeyOf(request.user!)
      const ids = (request.query as { ids?: string }).ids !== undefined
      const who = `${account}:${(request.params as { serverId: string }).serverId}`
      if (!(await allowed(this, ids ? 'memberIds' : 'memberList', who))) return tooMany(this, reply, ids ? 'memberIds' : 'memberList', who)
      if (!ids && !(await allowed(this, 'memberListAll', account))) return tooMany(this, reply, 'memberListAll', account)
    }],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const query = parseMemberQuery(request.query as Record<string, string | undefined>)
      if (typeof query === 'string') return reply.status(400).send({ error: request.t('Bad request'), message: query })
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await listMembers(fastify, serverId, query, request.user!.id))
    },
  })
}

export default serverRoutes