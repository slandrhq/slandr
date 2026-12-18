import { dropPollsOf, withPolls } from '../../lib/polls.js'
import { withReactions } from '../../lib/reactions.js'
import { beforeDeleting } from '../../lib/deletions.js'
import { removeAttachmentsOf, withAttachments } from '../../lib/attachments.js'
import { withForwards } from '../../lib/forwards.js'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { aroundWindow } from '../../lib/history.js'
import { alias } from 'drizzle-orm/pg-core'
import { AddGroupMembersSchema, CreateGroupSchema, DELETED_COUNT_MAX, DeletedRangesQuerySchema, type DeletedRanges, EditMessageSchema, GROUP_MAX, MessageHistoryQuerySchema, MuteConversationSchema, OpenDmSchema, RenameGroupSchema, muteEnds, SearchQuerySchema, SocketEvents, EVERYONE_TOKEN, HERE_TOKEN, ROLE_MENTION_PATTERN, issueWords } from '@slandr/shared'
import { channels, dmParticipants, messageForwards, messages, user, polls } from '../../db/index.js'
import { requireAuth, requireNotDemo, requirePerson } from '../../middleware/requireAuth.js'
import { DEMO_UNREACHABLE, anyDemo } from '../../lib/demo.js'
import { getChannelAccess } from '../../lib/access.js'
import { presenceFields, presenceOf, userRoom, type PresenceInfo } from '../../socket/handlers/presence.js'
import { searchMessages } from '../../lib/search.js'
import { customStatusOf } from '../../lib/profile.js'
import { avatarOf } from '../../lib/avatar.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { dmKey, openDm } from '../../lib/dms.js'
import { mayMessage } from '../../lib/people.js'
import { alreadyIn, announceGroupEvent, dmsChanged, dropFromGroup, groupMembers, participantIds, postGroupEvent, writeGroupEvent } from '../../lib/groups.js'
import { voiceInviteColumns } from '../../lib/voiceInvites.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'
import { markUnreadAt, readsChanged } from '../../lib/reads.js'
import { callIn, encryptionEndsCall, leftConversation, ringRefusal } from '../../lib/dmCalls.js'
import { tell } from '../../lib/e2eeRoster.js'
import { REFUSED_WORDS } from '../../lib/e2eeSend.js'

type Params = { channelId: string }


// ------------------------------------------------------------------
// Direct messages (2.3): a channel with no server and exactly two people.
// You start one with someone you share a server with or a friend (2.4); it
// stays (and can go on) after that ends, unless one of you blocks the other
// (2.10). Deactivated people are hidden.
// No threads and no mentions in DMs.
// ------------------------------------------------------------------
const dmRoutes: FastifyPluginAsync = async (fastify) => {
  const other = alias(dmParticipants, 'other')
  const mine = alias(dmParticipants, 'mine')

  /** The conversation and the other person, if you're in it; otherwise the reply is sent. */
  async function conversation(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) {
    const me = request.user!.id
    const access = await getChannelAccess(fastify.db, me, request.params.channelId)
    if (!access?.dm) {
      reply.status(404).send({ error: request.t('Not found') })
      return null
    }
    if (access.channel.isGroup) return { channelId: access.channel.id, person: null, group: true as const }
    const [person] = await fastify.db
      .select({ id: user.id, name: user.name, image: avatarOf(user), deactivatedAt: user.deactivatedAt, bio: user.bio, bot: user.isBot })
      .from(other)
      .innerJoin(user, eq(other.userId, user.id))
      .where(and(eq(other.channelId, access.channel.id), ne(other.userId, me)))
      .limit(1)
    // The other person deleted or deactivated their account: nothing to show.
    if (!person || person.deactivatedAt) {
      reply.status(404).send({ error: request.t('Not found') })
      return null
    }
    return { channelId: access.channel.id, person, group: false as const }
  }

  /** A group's name, manager and people (with presence), for its header and People panel. */
  async function groupInfo(channelId: string) {
    const [group] = await fastify.db.select({ name: channels.name, ownerId: channels.ownerId }).from(channels).where(eq(channels.id, channelId)).limit(1)
    const people = await groupMembers(fastify.db, channelId)
    const presence = await presenceOf(fastify, people.map((p) => p.id))
    return { name: group?.name ?? '', ownerId: group?.ownerId ?? null, people: people.map((p) => ({ ...p, ...presenceFields(presence, p.id) })) }
  }

  /** Opening a conversation you closed (0.9.18) puts it back on your list, on every device. */
  const reopen = async (me: string, channelId: string) => {
    const opened = await fastify.db.update(dmParticipants).set({ closedAt: null })
      .where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, me), isNotNull(dmParticipants.closedAt)))
      .returning({ channelId: dmParticipants.channelId })
    if (opened.length) dmsChanged(fastify, [me])
  }

  // ----------------------------------------------------------------
  // GET /api/dms
  // Your conversations, latest first: who (one person, with presence, or a
  // group's name and people), the last message ("You: …" when it was
  // yours), whether it's unread, until when you muted it, and whether
  // you closed it (0.9.18: closedAt, until someone writes in it again or
  // you open it). Closed ones are listed too: the lists of conversations
  // leave them out, while forwarding and an open conversation still find them.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const last = (column: string) => sql.raw(`(select m.${column} from messages m where m.channel_id = "channels"."id" and m.deleted_at is null order by m.created_at desc limit 1)`)
      const rows = await fastify.db
        .select({
          channelId: channels.id,
          createdAt: channels.createdAt,
          isGroup: channels.isGroup,
          name: channels.name,
          ownerId: channels.ownerId,
          // An encrypted message's preview is for the device to make: the server has nothing to show
          lastContent: sql<string | null>`(select case when m.e2ee_epoch is not null then '' when m.content <> '' then m.content else coalesce((select 'Forwarded: ' || left(f.content, 200) from message_forwards f where f.message_id = m.id), '') end from messages m where m.channel_id = "channels"."id" and m.deleted_at is null order by m.created_at desc limit 1)`,
          lastEncrypted: sql<boolean>`coalesce((select m.e2ee_epoch is not null from messages m where m.channel_id = "channels"."id" and m.deleted_at is null order by m.created_at desc limit 1), false)`,
          encryption: channels.encryption,
          // Whether any encrypted message is stored here (1.0.0 fix round 1, S1): leaving a group then gives up its copy
          // of them, so the app warns. Only a conversation that's encrypted or has an encryption line (the partial
          // index messages_encryption_line_idx) is looked at, and then through messages_sealed_idx (migration 0172),
          // which holds only the encrypted messages: each costs an index probe however long its plain history
          hasSealed: sql<boolean>`case when ${channels.encryption} <> 'off' or exists (select 1 from messages m where m.channel_id = ${channels.id} and (m.event->>'kind') in ('unencrypted', 'encrypted', 'encryption-waiting'))
            then exists (select 1 from messages m where m.channel_id = ${channels.id} and m.e2ee_epoch is not null and m.deleted_at is null) else false end`,
          lastAuthorId: sql<string | null>`${last('author_id')}`,
          lastEvent: sql<unknown>`${last('event')}`,
          lastAt: sql<Date | null>`(select max(m.created_at) from messages m where m.channel_id = ${channels.id} and m.deleted_at is null)`.mapWith(messages.createdAt),
          unread: sql<boolean>`exists (
            select 1 from messages m
            where m.channel_id = ${channels.id} and m.deleted_at is null and m.author_id is distinct from ${me}
              and m.created_at > coalesce((select r.last_read_at from channel_reads r where r.user_id = ${me} and r.channel_id = ${channels.id}),
                case when ${channels.isGroup} then ${mine.joinedAt} else ${channels.createdAt} end)
          )`,
          mutedUntil: mine.mutedUntil,
          closedAt: mine.closedAt,
        })
        .from(mine)
        .innerJoin(channels, eq(channels.id, mine.channelId))
        .where(eq(mine.userId, me))
      const ids = rows.map((r) => r.channelId)
      const others = ids.length === 0 ? [] : await fastify.db
        .select({ channelId: other.channelId, id: user.id, name: user.name, image: avatarOf(user), joinedAt: other.joinedAt, customStatus: customStatusOf(user), bot: user.isBot })
        .from(other)
        .innerJoin(user, eq(user.id, other.userId))
        .where(and(inArray(other.channelId, ids), ne(other.userId, me), isNull(user.deactivatedAt)))
        .orderBy(asc(other.joinedAt))
      const byChannel = new Map<string, typeof others>()
      for (const o of others) byChannel.set(o.channelId, [...(byChannel.get(o.channelId) ?? []), o])
      const presence = await presenceOf(fastify, [...new Set(others.map((o) => o.id))])
      type Person = { id: string; name: string; image: string | null; customStatus: unknown } & PresenceInfo
      type Row = (typeof rows)[number]
      type Conversation = Omit<Row, 'isGroup' | 'name' | 'ownerId' | 'mutedUntil' | 'closedAt'> & { mutedUntil: string | null; closedAt: string | null } & { person: Person | null; group: { name: string; ownerId: string | null; people: Person[]; count: number } | null }
      const conversations = rows
        .flatMap((r): Conversation[] => {
          const people = (byChannel.get(r.channelId) ?? []).map(({ channelId: _, joinedAt: __, ...p }) => ({ ...p, ...presenceFields(presence, p.id), customStatus: presenceFields(presence, p.id).online ? p.customStatus : null }))
          const base = { channelId: r.channelId, createdAt: r.createdAt, lastContent: r.lastContent, lastEncrypted: r.lastEncrypted, hasSealed: r.hasSealed, encryption: r.encryption, lastAuthorId: r.lastAuthorId, lastEvent: r.lastEvent, lastAt: r.lastAt, unread: r.unread, mutedUntil: r.mutedUntil?.toISOString() ?? null, closedAt: r.closedAt?.toISOString() ?? null }
          if (r.isGroup) return [{ ...base, person: null, group: { name: r.name, ownerId: r.ownerId, people, count: people.length + 1 } }]
          // The other person deleted or deactivated their account: hidden.
          return people[0] ? [{ ...base, person: people[0], group: null }] : []
        })
        .sort((a, b) => new Date(b.lastAt ?? b.createdAt).getTime() - new Date(a.lastAt ?? a.createdAt).getTime())
      return reply.send({ conversations })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/dms/people?q=
  // Who you can start a DM with (2.7): your friends, and people you share
  // a server with (and in which servers). Nobody with a block either way.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { q?: string } }>('/people', {
    // (typed into as you look for someone: its own limit, 0.10.0)
    preHandler: [requireAuth, rateLimit('people')],
    async handler(request, reply) {
      const me = request.user!.id
      // In the database, 51 at most (0.10.0): until then every co-member of every server came back and was sorted here,
      // which for someone in a large server held the server up on every keystroke. As GET /api/friends/people does it.
      const q = request.query.q?.trim().slice(0, 100) ?? ''
      const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`)
      const { rows } = await fastify.db.execute<{ id: string; friend: boolean }>(sql`
        select c.id, bool_or(c.friend) as friend
        from (
          select theirs.user_id as id, false as friend
            from server_members mine join server_members theirs on theirs.server_id = mine.server_id and theirs.user_id <> ${me}
            where mine.user_id = ${me}
          union all
          select f.friend_id, true from friends f where f.user_id = ${me}
        ) c
        join "user" u on u.id = c.id
        -- (a demo account, 0.9.19, takes no messages: not offered; nobody with a block either way)
        where u.deactivated_at is null and u.demo_at is null ${q ? sql`and u.name ilike ${`%${escaped}%`}` : sql``}
          and not exists (select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id = u.id) or (b.blocker_id = u.id and b.blocked_id = ${me}))
        group by c.id, u.name
        order by bool_or(c.friend) desc, lower(u.name), c.id
        limit 51`)
      const ids = rows.slice(0, 50).map((r) => r.id)
      const friend = new Set(rows.filter((r) => r.friend).map((r) => r.id))
      const found = ids.length ? await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user) }).from(user).where(inArray(user.id, ids)) : []
      const shared = ids.length
        ? (await fastify.db.execute<{ id: string; name: string }>(sql`
            select distinct theirs.user_id as id, s.name
            from server_members mine join server_members theirs on theirs.server_id = mine.server_id
            join servers s on s.id = mine.server_id
            where mine.user_id = ${me} and theirs.user_id = any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))
            order by s.name`)).rows
        : []
      const list = found
        .map((p) => ({ ...p, friend: friend.has(p.id), servers: shared.filter((r) => r.id === p.id).map((r) => r.name) }))
        .sort((a, b) => Number(b.friend) - Number(a.friend) || a.name.localeCompare(b.name))
      const presence = await presenceOf(fastify, list.map((p) => p.id))
      return reply.send({ people: list.map((p) => ({ ...p, ...presenceFields(presence, p.id) })), more: rows.length > 50 })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms  { userId }
  // Open your conversation with someone, starting it if there isn't one.
  // Starting needs a server in common or a friendship; an existing one
  // opens (to read) even after that ends, and even after a block.
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requireNotDemo, rateLimit('openDm')],
    async handler(request, reply) {
      const parsed = OpenDmSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      const them = parsed.data.userId
      if (them === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't message yourself.") })
      const [person] = await fastify.db.select({ id: user.id, deactivatedAt: user.deactivatedAt, demoAt: user.demoAt }).from(user).where(eq(user.id, them)).limit(1)
      // No such account, or a deactivated one, reads as a stranger does (0.10.0 F9a, S118: a 404 told an account that
      // exists from one that doesn't); a bot is told what it's told of a stranger
      const notBot = () => reply.status(403).send({ error: request.t('Forbidden'), message: request.t('A bot can answer people who message it, not message them first.'), code: 'BOT' })
      const stranger = () => reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can message friends and people you share a server with.') })
      if (!person || person.deactivatedAt) return request.user!.bot ? notBot() : stranger()
      // A demo account (0.9.19) sends and takes no messages
      if (person.demoAt) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      const [existing] = await fastify.db.select({ id: channels.id }).from(channels).where(eq(channels.dmKey, dmKey(me, them))).limit(1)
      if (existing) {
        await reopen(me, existing.id)
        return reply.send({ channelId: existing.id })
      }
      // A bot (0.8.0) answers people who message it; it doesn't message first.
      if (request.user!.bot) return notBot()

      if (!(await mayMessage(fastify.db, me, them))) return stranger()

      const { channelId } = await openDm(fastify.db, me, them)
      return reply.status(201).send({ channelId })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/dms/:channelId
  // The conversation's other person and whether they're online, or a
  // group's name, manager and people.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      // Until when you muted it (0.9.18): a call in it rings without sound
      const [own] = await fastify.db.select({ mutedUntil: dmParticipants.mutedUntil }).from(dmParticipants)
        .where(and(eq(dmParticipants.channelId, found.channelId), eq(dmParticipants.userId, request.user!.id))).limit(1)
      const mutedUntil = own?.mutedUntil?.toISOString() ?? null
      // The call running here (0.9.18, part two), and in a DM whether they take calls from you: null when they do,
      // else 'friends', 'nobody' or 'blocked' (the call buttons are off, saying why)
      const call = await callIn(fastify, found.channelId)
      if (found.group) return reply.send({ channelId: found.channelId, person: null, group: await groupInfo(found.channelId), mutedUntil, call, ring: null })
      const presence = await presenceOf(fastify, [found.person.id])
      const { deactivatedAt: _, ...person } = found.person
      const ring = await ringRefusal(fastify, request.user!.id, person.id)
      return reply.send({ channelId: found.channelId, person: { ...person, ...presenceFields(presence, person.id) }, group: null, mutedUntil, call, ring })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/groups  { userIds, name? }
  // Start a group (2.7) with 2 to 9 others you may message (friends and
  // people you share a server with, no block either way). You manage it.
  // ----------------------------------------------------------------
  fastify.post('/groups', {
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('openDm')],
    async handler(request, reply) {
      const parsed = CreateGroupSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      const others = parsed.data.userIds.filter((id) => id !== me)
      if (others.length < 2) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A group needs at least two other people.') })
      if (await anyDemo(fastify.db, others)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      for (const id of others) {
        if (!(await mayMessage(fastify.db, me, id))) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can add friends and people you share a server with.') })
      }
      const channelId = await fastify.db.transaction(async (tx) => {
        const [made] = await tx.insert(channels).values({ serverId: null, name: parsed.data.name ?? '', type: 'text', isGroup: true, ownerId: me }).returning({ id: channels.id })
        await tx.insert(dmParticipants).values([me, ...others].map((userId) => ({ channelId: made.id, userId })))
        return made.id
      })
      await postGroupEvent(fastify, channelId, me, { kind: 'started', userIds: others })
      if (parsed.data.name) await postGroupEvent(fastify, channelId, me, { kind: 'renamed', name: parsed.data.name })
      dmsChanged(fastify, [me, ...others])
      return reply.status(201).send({ channelId })
    },
  })

  /** A group you're in, or the reply is sent. */
  async function inGroup(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) {
    const found = await conversation(request, reply)
    if (!found) return null
    if (!found.group) { reply.status(400).send({ error: request.t('Bad request'), message: request.t('That’s not a group.') }); return null }
    const [group] = await fastify.db.select({ ownerId: channels.ownerId, name: channels.name }).from(channels).where(eq(channels.id, found.channelId)).limit(1)
    return { channelId: found.channelId, ownerId: group?.ownerId ?? null, name: group?.name ?? '' }
  }

  // ----------------------------------------------------------------
  // PATCH /api/dms/:channelId  { name } — rename a group (its manager).
  // ----------------------------------------------------------------
  fastify.patch<{ Params: Params }>('/:channelId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      // (who asks first, then the body: 0.10.0 F9a, S115)
      const group = await inGroup(request, reply)
      if (!group) return
      const parsed = RenameGroupSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      if (group.ownerId !== me) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only the person who manages the group can rename it.') })
      if (parsed.data.name === group.name) return reply.send({ name: group.name })
      await fastify.db.update(channels).set({ name: parsed.data.name, updatedAt: new Date() }).where(eq(channels.id, group.channelId))
      await postGroupEvent(fastify, group.channelId, me, { kind: 'renamed', name: parsed.data.name })
      dmsChanged(fastify, await participantIds(fastify.db, group.channelId))
      return reply.send({ name: parsed.data.name })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/members  { userIds }
  // Anyone in a group adds people they may message, up to GROUP_MAX.
  // ----------------------------------------------------------------
  /** An encrypted group's people changed (0.9.2): their devices change its keys, so a newcomer reads what follows and someone gone doesn't. */
  const keysMoved = async (channelId: string, ids: string[]) => {
    const [found] = await fastify.db.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, channelId)).limit(1)
    if (found && found.encryption !== 'off' && ids.length) fastify.io.to(ids.map(userRoom)).emit('e2ee:conversation', { channelId })
  }

  fastify.post<{ Params: Params }>('/:channelId/members', {
    preHandler: [requireAuth, requireNotDemo, rateLimit('openDm')],
    async handler(request, reply) {
      const group = await inGroup(request, reply)
      if (!group) return
      const parsed = AddGroupMembersSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      const present = await participantIds(fastify.db, group.channelId)
      const adding = parsed.data.userIds.filter((id) => !present.includes(id))
      if (adding.length === 0) return reply.send({ added: [] })
      if (present.length + adding.length > GROUP_MAX) return reply.status(409).send({ error: request.t('Group is full'), message: request.t('A group has at most {{max}} people.', { max: GROUP_MAX }) })
      if (await anyDemo(fastify.db, adding)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      for (const id of adding) {
        if (!(await mayMessage(fastify.db, me, id))) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can add friends and people you share a server with.') })
      }
      // An encrypted group takes no bot (0.9.2): a bot is a program that reads what it's sent.
      const [{ encryption }] = await fastify.db.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, group.channelId)).limit(1)
      if (encryption !== 'off' && (await fastify.db.select({ id: user.id }).from(user).where(and(inArray(user.id, adding), eq(user.isBot, true))).limit(1)).length) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A bot can’t be added to an encrypted conversation. Continue without encryption first.'), code: 'BOT' })
      }
      await fastify.db.insert(dmParticipants).values(adding.map((userId) => ({ channelId: group.channelId, userId }))).onConflictDoNothing()
      const added = [...(await alreadyIn(fastify.db, group.channelId, adding))]
      await postGroupEvent(fastify, group.channelId, me, { kind: 'added', userIds: added })
      dmsChanged(fastify, [...present, ...added])
      await keysMoved(group.channelId, [...present, ...added])
      return reply.send({ added })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/dms/:channelId/members/:userId
  // The manager removes someone; anyone removes themself (Leave group).
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Params & { userId: string } }>('/:channelId/members/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const group = await inGroup(request, reply)
      if (!group) return
      const me = request.user!.id
      const them = request.params.userId === 'me' ? me : request.params.userId
      if (them !== me && group.ownerId !== me) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only the person who manages the group can remove people.') })
      const everyone = await participantIds(fastify.db, group.channelId)
      if (!everyone.includes(them)) return reply.status(404).send({ error: request.t('Not found') })
      const result = await dropFromGroup(fastify, group.channelId, them)
      // Out of the group is out of its call and its ringing (0.9.18); the last one out takes the call along
      await leftConversation(fastify, group.channelId, them, result.deleted)
      if (!result.deleted) await postGroupEvent(fastify, group.channelId, me, them === me ? { kind: 'left' } : { kind: 'removed', userIds: [them] })
      dmsChanged(fastify, everyone)
      if (!result.deleted) await keysMoved(group.channelId, everyone.filter((id) => id !== them))
      return reply.send({ ownerId: result.ownerId })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/dms/:channelId/messages?before=&limit= (or ?after=, ?around=)
  // History, oldest → newest per page, like a channel's.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId/messages', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const query = MessageHistoryQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
      const found = await conversation(request, reply)
      if (!found) return
      const { before, after, around, limit } = query.data
      // Cursors compare inside SQL (microsecond timestamps); see the channel route.
      const anchorId = before ?? after ?? around
      const anchorRow = sql`(select created_at, id from ${messages} where id = ${anchorId ?? null} and channel_id = ${found.channelId})`
      const position = sql`(${messages.createdAt}, ${messages.id})`
      const fetchPage = (cursor: ReturnType<typeof sql> | undefined, newer: boolean, n: number) => fastify.db
        .select({
          id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content,
          editedAt: messages.editedAt, createdAt: messages.createdAt, previewsHidden: messages.previewsHidden, sensitive: messages.sensitive, event: messages.event,
          // Encrypted (0.9.2): `content` is ciphertext, made with this epoch's key
          e2eeEpoch: messages.e2eeEpoch,
          author: { id: user.id, name: user.name, image: avatarOf(user) },
          voiceInvite: voiceInviteColumns,
        })
        .from(messages)
        .leftJoin(user, eq(messages.authorId, user.id))
        .where(and(eq(messages.channelId, found.channelId), isNull(messages.deletedAt), cursor))
        .orderBy(...(newer ? [asc(messages.createdAt), asc(messages.id)] : [desc(messages.createdAt), desc(messages.id)]))
        .limit(n + 1)
      let page: Awaited<ReturnType<typeof fetchPage>>
      let hasMore = true
      let hasNewer: boolean | undefined
      if (after) {
        const rows = await fetchPage(sql`${position} > ${anchorRow}`, true, limit)
        hasNewer = rows.length > limit
        page = rows.slice(0, limit)
      } else if (around) {
        const window = await aroundWindow(fetchPage, sql`${position} <= ${anchorRow}`, sql`${position} > ${anchorRow}`, limit)
        ;({ hasMore, hasNewer, page } = window)
      } else {
        const rows = await fetchPage(before ? sql`${position} < ${anchorRow}` : undefined, false, limit)
        hasMore = rows.length > limit
        page = rows.slice(0, limit).reverse()
      }
      const shaped = page.map((m) => ({ ...m, author: m.author?.id ? m.author : null, mentions: [] }))
      return reply.send({ messages: await withForwards(fastify.db, await withAttachments(fastify.db, await withPolls(fastify.db, await withReactions(fastify.db, shaped, request.user!.id), request.user!.id))), hasMore, ...(hasNewer !== undefined && { hasNewer }) })
    },
  })

  // ----------------------------------------------------------------
  // (0.10.0 E3-5 slice 5, decision E-D5) Encrypted messages the instance holds deleted between pairs of messages: for each
  // range of `ranges` ("a:b,…", message ids of this conversation, at most DELETED_RANGES_MAX; ":b" from the conversation's
  // start), how many of each author's
  // encrypted messages (`e2ee_epoch` set) lie deleted strictly between its two ends, in the history's order. A device asks
  // only when a sender's counter skips where the listing doesn't explain it (no key, broken, needs a newer Slandr), so a
  // missing message the instance lists as deleted isn't said to be missing. The conversation's participants only, as its
  // history. An end that isn't a message of this conversation counts nothing.
  // Fix round 1 (Codex's round 1 C5, N5): its own limit (`deletedRanges`, the app asks at most once each 400 ms a
  // conversation, about once a page it loads); each range asked once however often it's repeated; at most
  // DELETED_COUNT_MAX rows read for a range (past that it answers `more`), through the partial index of deleted encrypted
  // rows (migration 0165), so one request reads at most 50 × 1,000 index entries whatever the history's length.
  // Fix round 2 (R2-S1): counted from the range's start again, not from when the asker joined: a member taken out of a
  // group and added back joins anew, while the history is served from the group's start and their device still opens
  // what it held keys for, so a skip there over a message deleted then had gone unexplained (a false line). A later
  // member is so told how many encrypted messages each person deleted before they joined, in the history they're served.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId/deleted', {
    preHandler: [requireAuth, rateLimit('deletedRanges')],
    async handler(request, reply) {
      const query = DeletedRangesQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: request.t('Validation failed') })
      const found = await conversation(request, reply)
      if (!found) return
      const asked = query.data.ranges
      const ranges = [...new Map(asked.map((x) => [`${x.from}:${x.to}`, x])).values()]
      // (the ids as two array parameters, each a Postgres array literal of validated uuids)
      const { rows } = await fastify.db.execute<{ i: number; author_id: string | null; n: number }>(sql`
        select r.i::int as i, d.author_id, count(*)::int as n
        from unnest(${`{${ranges.map((x) => x.from || 'NULL').join(',')}}`}::uuid[], ${`{${ranges.map((x) => x.to).join(',')}}`}::uuid[]) with ordinality as r(a, b, i)
        left join ${messages} ea on ea.id = r.a and ea.channel_id = ${found.channelId}
        join ${messages} eb on eb.id = r.b and eb.channel_id = ${found.channelId}
        cross join lateral (
          -- (where the range starts: after its first end, or the conversation's start; the bounds are plain row
          -- comparisons, so the scan is of the partial index between them)
          select case when ea.id is null then '-infinity'::timestamptz else ea.created_at end as lo_at,
            case when ea.id is null then '00000000-0000-0000-0000-000000000000'::uuid else ea.id end as lo_id
        ) lo
        cross join lateral (
          select m.author_id from ${messages} m
          where m.channel_id = ${found.channelId} and m.deleted_at is not null and m.e2ee_epoch is not null and m.author_id is not null
            and (m.created_at, m.id) > (lo.lo_at, lo.lo_id) and (m.created_at, m.id) < (eb.created_at, eb.id)
          order by m.created_at, m.id
          limit ${DELETED_COUNT_MAX + 1}
        ) d
        where r.a is null or ea.id is not null
        group by r.i, d.author_id`)
      const byRange = new Map<string, { authorId: string; n: number }[]>()
      for (const row of rows) {
        const x = ranges[row.i - 1], k = `${x.from}:${x.to}`
        byRange.set(k, [...(byRange.get(k) ?? []), { authorId: row.author_id!, n: row.n }])
      }
      const answer: DeletedRanges = {
        ranges: asked.map((x) => {
          const deleted = byRange.get(`${x.from}:${x.to}`) ?? []
          return { from: x.from, to: x.to, deleted, ...(deleted.reduce((t, d) => t + d.n, 0) > DELETED_COUNT_MAX && { more: true as const }) }
        }),
      }
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(answer)
    },
  })

  // ----------------------------------------------------------------
  // GET /api/dms/:channelId/search?q= — search this conversation (2.3).
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId/search', {
    preHandler: [requireAuth, rateLimit('search')],
    async handler(request, reply) {
      const query = SearchQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
      const found = await conversation(request, reply)
      if (!found) return
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await searchMessages(fastify.db, { serverId: null, channelId: found.channelId }, query.data))
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/read — you've seen it up to now. (Reading
  // doesn't reopen one you closed: a tab left open on it reads it again
  // whenever it comes into view.)
  // ----------------------------------------------------------------
  const readSql = (me: string, channelId: string) => sql`
    insert into channel_reads (user_id, channel_id, last_read_at)
    values (${me}, ${channelId}, coalesce((select max(created_at) from messages where channel_id = ${channelId}), now()))
    on conflict (user_id, channel_id) do update set last_read_at = greatest(channel_reads.last_read_at, excluded.last_read_at)`

  fastify.post<{ Params: Params }>('/:channelId/read', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      await fastify.db.execute(readSql(request.user!.id, found.channelId))
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/open
  // You went to it on purpose (0.9.18): one you closed is back on your
  // list, on every device. The app asks as it opens a conversation.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/open', {
    preHandler: [requireAuth, rateLimit('dmSettings')],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      await reopen(request.user!.id, found.channelId)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/messages/:messageId/unread
  // Mark unread (0.9.18): your place goes back to just before this
  // message, until you read it again. Your devices are told. → { lastReadAt }
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params & { messageId: string } }>('/:channelId/messages/:messageId/unread', {
    preHandler: [requireAuth, rateLimit('readMarks')],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      const me = request.user!.id
      const [message] = await fastify.db
        .select({ id: messages.id, channelId: messages.channelId })
        .from(messages)
        .where(and(eq(messages.id, request.params.messageId), eq(messages.channelId, found.channelId), isNull(messages.deletedAt)))
        .limit(1)
      if (!message) return reply.status(404).send({ error: request.t('Not found') })
      const lastReadAt = await markUnreadAt(fastify.db, me, { ...message, parentId: null })
      readsChanged(fastify, me, { kind: 'unread', serverId: null, channelIds: [found.channelId] })
      return reply.send({ lastReadAt })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/dms/:channelId/mute  { duration: '15m' | '1h' | '8h' | '24h' | 'forever' | null }
  // Mute a conversation for you (0.9.18): no notification, sound or push
  // from it, and it doesn't count toward the badge, until it runs out or
  // you unmute it (null). Your other devices follow. → { mutedUntil }
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/:channelId/mute', {
    preHandler: [requireAuth, rateLimit('dmSettings')],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      const parsed = MuteConversationSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      const mutedUntil = parsed.data.duration ? muteEnds(parsed.data.duration) : null
      await fastify.db.update(dmParticipants).set({ mutedUntil: mutedUntil ? new Date(mutedUntil) : null })
        .where(and(eq(dmParticipants.channelId, found.channelId), eq(dmParticipants.userId, me)))
      dmsChanged(fastify, [me])
      return reply.send({ mutedUntil })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/close
  // Close a conversation (0.9.18): off your list (Home's and the column
  // beside a conversation) until someone writes in it again or you open
  // it. Only for you; read up to now as it goes, so nothing hidden counts
  // as waiting for you. A group stays a group: Leave is what takes you out.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/close', {
    preHandler: [requireAuth, rateLimit('dmSettings')],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      const me = request.user!.id
      // Read and closed in one statement: nothing written between the two can be both hidden and unread.
      await fastify.db.execute(sql`
        with read as (${readSql(me, found.channelId)} returning 1)
        update dm_participants set closed_at = now() where channel_id = ${found.channelId} and user_id = ${me}`)
      dmsChanged(fastify, [me])
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/unencrypted (1.0.0): Continue without
  // encryption. Encrypted messages aren't in this version, so nothing can
  // be sent in an encrypted conversation; whoever may switch its encryption
  // (either person in a DM, whoever started a group, or any member of a group
  // whose starter is gone) switches it off here.
  // Everyone in it sees one line, which says so and that this version
  // couldn't encrypt (`unavailable`). Nothing sealed is touched: its
  // messages, its group and its keys stay as stored, and the stored sealed
  // turn-off (e2ee_off_event) and the epoch it was turned on at aren't
  // changed. A later version reads the line as a turn-off this instance
  // made, with no sealed one from a device.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/unencrypted', {
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('dmSettings')],
    async handler(request, reply) {
      const found = await conversation(request, reply)
      if (!found) return
      const me = request.user!.id
      const channelId = found.channelId
      // In a group, whoever started it (as turning it off was). When they can't any more (their account is gone,
      // deactivated or being deleted, or they've left without the group passing on), any member still in it may: only
      // Continue makes an encrypted group usable in this version, so otherwise nobody ever could (fix round 1, S-1).
      if (found.group) {
        const [row] = await fastify.db.select({ ownerId: channels.ownerId }).from(channels).where(eq(channels.id, channelId)).limit(1)
        const [starter] = row?.ownerId ? await fastify.db
          .select({ id: user.id })
          .from(dmParticipants)
          .innerJoin(user, eq(user.id, dmParticipants.userId))
          .where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, row.ownerId), isNull(user.deactivatedAt), isNull(user.erasingAt)))
          .limit(1) : []
        if (starter && starter.id !== me) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('In a group, whoever started it continues it without encryption.'), code: 'NOT_STARTER' })
      }
      // The switch and its line in one transaction, with the conversation's row held the way each send holds it
      // (lib/e2eeSend.ts, `for share`): sends in flight finish first, and a send after it reads `off`. Two at once: the
      // second reads `off` and is answered 409, so there's one line
      const line = await fastify.db.transaction(async (tx) => {
        const [ch] = await tx.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, channelId)).for('no key update')
        if (!ch || ch.encryption === 'off') return null
        await tx.update(channels).set({ encryption: 'off' }).where(eq(channels.id, channelId))
        return writeGroupEvent(tx, channelId, me, { kind: 'unencrypted', unavailable: true })
      })
      if (!line) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This conversation isn’t encrypted.'), code: 'NOT_ENCRYPTED' })
      // An encrypted call still running there (between apps of an earlier version) ends, its line saying why
      await encryptionEndsCall(fastify, channelId, 'off')
      await announceGroupEvent(fastify, line)
      await tell(fastify, channelId, { encryption: 'off' })
      dmsChanged(fastify, await participantIds(fastify.db, channelId))
      return reply.send({ encryption: 'off' })
    },
  })

  // ----------------------------------------------------------------
  // PATCH / DELETE /api/dms/:channelId/messages/:messageId
  // Edit or delete your own message.
  // ----------------------------------------------------------------
  const ownMessage = async (request: FastifyRequest<{ Params: Params & { messageId: string } }>, reply: FastifyReply) => {
    const found = await conversation(request, reply)
    if (!found) return null
    const [message] = await fastify.db
      .select({ authorId: messages.authorId, event: messages.event })
      .from(messages)
      .where(and(eq(messages.id, request.params.messageId), eq(messages.channelId, found.channelId), isNull(messages.deletedAt)))
      .limit(1)
    if (!message) { reply.status(404).send({ error: request.t('Not found') }); return null }
    if (message.authorId !== request.user!.id) { reply.status(403).send({ error: request.t('Forbidden') }); return null }
    // A line in the conversation (a call, a group's change) is the conversation's record, not a message to edit or delete
    if (message.event) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t('That line can’t be edited or deleted.') }); return null }
    return found
  }

  fastify.patch<{ Params: Params & { messageId: string } }>('/:channelId/messages/:messageId', {
    // (each edit reaches the conversation's people: limited, 0.10.0)
    preHandler: [requireAuth, rateLimit('edit')],
    async handler(request, reply) {
      const found = await ownMessage(request, reply)
      if (!found) return
      const parsed = EditMessageSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      if (await mustAcceptAbout(fastify.db, request.user!.id)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' })
      // A poll (0.7.5) isn't edited.
      if ((await fastify.db.select({ id: polls.id }).from(polls).where(eq(polls.messageId, request.params.messageId)).limit(1)).length) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A poll can’t be edited.') })
      }
      // Anything sealed (1.0.0): an edit with an epoch isn't taken, nor a plain edit of an encrypted message, which would
      // write over what was sealed. A plain message stays editable in a conversation that's encrypted now, as before.
      if (parsed.data.e2ee) return reply.status(409).send({ error: request.t('Conflict'), message: request.t(REFUSED_WORDS.ENCRYPTION_UNAVAILABLE.save), code: 'ENCRYPTION_UNAVAILABLE' })
      const [updated] = await fastify.db
        .update(messages)
        // Direct messages have no @everyone, @here or role mentions (0.7.5).
        .set({ content: parsed.data.content.replaceAll(EVERYONE_TOKEN, '@everyone').replaceAll(HERE_TOKEN, '@here').replace(ROLE_MENTION_PATTERN, '@role'), editedAt: new Date() })
        .where(and(eq(messages.id, request.params.messageId), isNull(messages.e2eeEpoch)))
        .returning({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId, content: messages.content, editedAt: messages.editedAt, e2eeEpoch: messages.e2eeEpoch })
      if (!updated) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This message is encrypted, and this version of Slandr can’t edit it.'), code: 'ENCRYPTION_UNAVAILABLE' })
      const edited = { ...updated, mentions: [] }
      fastify.io.to(`channel:${found.channelId}`).emit(SocketEvents.MESSAGE_EDITED, edited)
      return reply.send({ message: edited })
    },
  })

  fastify.delete<{ Params: Params & { messageId: string } }>('/:channelId/messages/:messageId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const found = await ownMessage(request, reply)
      if (!found) return
      await beforeDeleting({ kind: 'message', ids: [request.params.messageId], channelId: found.channelId, actorId: request.user!.id, reason: 'deleted' })
      await fastify.db.update(messages).set({ deletedAt: new Date(), content: '' }).where(eq(messages.id, request.params.messageId))
      await removeAttachmentsOf(fastify.db, request.params.messageId, fastify.log)
      await dropPollsOf(fastify.db, [request.params.messageId])
      await fastify.db.delete(messageForwards).where(eq(messageForwards.messageId, request.params.messageId))
      fastify.io.to(`channel:${found.channelId}`).emit(SocketEvents.MESSAGE_DELETED, { id: request.params.messageId, channelId: found.channelId, parentId: null })
      return reply.status(204).send()
    },
  })
}

export default dmRoutes
