import type { FastifyInstance } from 'fastify'
import { blockersOf } from './people.js'
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { DEFAULT_NOTIFICATION_LEVEL, Permissions, markdownToPlain, SocketEvents, mentionedIds, mentionedRoleIds, mentionsEveryone, mentionsHere } from '@slandr/shared'
import { channelNotifications, channels, dmParticipants, memberRoles, notificationSettings, pages, roles, serverMembers, servers, user, type getDb } from '../db/index.js'
import { can, getChannelAccess } from './access.js'
import { presenceOf, userRoom } from '../socket/handlers/presence.js'
import { threadFollowers } from './threads.js'
import { avatarOf } from './avatar.js'
import { pushTopic, sendPush, type PushPayload } from './push.js'
import { wordsFor } from './i18n.js'

type Db = ReturnType<typeof getDb>

export interface MentionRef {
  id: string
  // A role (0.7.5), shown in its color; absent for a person
  kind?: 'role'
  color?: string | null
  // Shown as @name. null: not someone this server can name, either because
  // the account is gone (deleted: "@Deleted User") or because they aren't a
  // member ("@someone"), so a hand-typed <@id> can't reveal anyone's name.
  name: string | null
  deleted: boolean
}

/** Names for the people (and roles, 0.7.5) mentioned in some messages in a server. */
export async function resolveMentions(db: Db, serverId: string | null, contents: string[]): Promise<Map<string, MentionRef>> {
  const ids = [...new Set(contents.flatMap(mentionedIds))]
  const roleIds = [...new Set(contents.flatMap(mentionedRoleIds))]
  // Direct messages have no mentions (2.3).
  if ((ids.length === 0 && roleIds.length === 0) || !serverId) return new Map()
  const out = new Map<string, MentionRef>()
  if (roleIds.length) {
    const found = await db.select({ id: roles.id, name: roles.name, color: roles.color }).from(roles).where(and(eq(roles.serverId, serverId), inArray(roles.id, roleIds)))
    for (const id of roleIds) {
      const r = found.find((x) => x.id === id)
      out.set(`role:${id}`, { id, kind: 'role', name: r?.name ?? null, color: r?.color ?? null, deleted: !r })
    }
  }
  if (ids.length === 0) return out
  const found = await db
    // In a server, people go by their nickname there (0.7.7).
    .select({ id: user.id, name: sql<string>`coalesce(${serverMembers.nickname}, ${user.name})`, member: serverMembers.userId })
    .from(user)
    .leftJoin(serverMembers, and(eq(serverMembers.userId, user.id), eq(serverMembers.serverId, serverId)))
    .where(inArray(user.id, ids))
  const byId = new Map(found.map((u) => [u.id, u]))
  for (const id of ids) {
    const u = byId.get(id)
    out.set(id, { id, name: u?.member ? u.name : null, deleted: !u })
  }
  return out
}

/** The mentions in one message, from a resolved map. */
export const mentionsIn = (content: string, resolved: Map<string, MentionRef>): MentionRef[] => [
  ...mentionedIds(content).map((id) => resolved.get(id) ?? { id, name: null, deleted: false }),
  ...mentionedRoleIds(content).map((id) => resolved.get(`role:${id}`) ?? { id, kind: 'role' as const, name: null, deleted: true }),
]

/** Message text as a notification shows it: no formatting, spoilers hidden, mentions as @Name, trimmed. */
export function preview(content: string, resolved: Map<string, MentionRef>) {
  const text = markdownToPlain(content, (id, kind) => {
    const ref = resolved.get(kind === 'role' ? `role:${id}` : id)
    return ref?.name ?? (kind === 'role' ? 'deleted-role' : ref?.deleted ? 'Deleted User' : 'someone') // i18n-english: a mention in a notification preview sent to many
  }).replace(/\s+/g, ' ').trim()
  return text.length > 140 ? `${text.slice(0, 139)}…` : text
}

/**
 * Tell the people who want to know about a new message (5.6): everyone in
 * the server at "all", the people it mentions at "mentions", nobody at
 * "nothing". Only people who can view the channel; never the author;
 * deactivated accounts are skipped. Each gets it in their own room.
 */
export async function notifyNewMessage(fastify: FastifyInstance, message: {
  id: string
  channelId: string
  authorId: string
  content: string
  // A thread reply: it reaches the thread's participants and anyone it
  // mentions, not the whole channel (3.2)
  parentId?: string
}) {
  const db = fastify.db
  if (await notifyDirectMessage(fastify, message)) return
  const [channel] = await db
    .select({ id: channels.id, name: channels.name, serverId: channels.serverId, serverName: servers.name })
    .from(channels)
    .innerJoin(servers, eq(channels.serverId, servers.id))
    .where(eq(channels.id, message.channelId))
    .limit(1)
  if (!channel || !channel.serverId) return
  const serverId = channel.serverId

  const members = await db
    .select({
      id: serverMembers.userId, level: notificationSettings.level, ignoreEveryone: notificationSettings.ignoreEveryone,
      ignoreRoles: notificationSettings.ignoreRoles, serverMutedUntil: notificationSettings.mutedUntil,
      channelLevel: channelNotifications.level, channelMutedUntil: channelNotifications.mutedUntil,
      // their language, for a push's words (0.9.20)
      language: user.language,
    })
    .from(serverMembers)
    .innerJoin(user, eq(serverMembers.userId, user.id))
    .leftJoin(notificationSettings, and(eq(notificationSettings.userId, serverMembers.userId), eq(notificationSettings.serverId, serverMembers.serverId)))
    .leftJoin(channelNotifications, and(eq(channelNotifications.userId, serverMembers.userId), eq(channelNotifications.channelId, channel.id)))
    .where(and(eq(serverMembers.serverId, serverId), isNull(user.deactivatedAt)))

  // Who it mentions (0.7.5): people by name, everyone, those online now, or a
  // role's holders; each person may ignore @everyone and @here, or role mentions.
  const mentioned = new Set(mentionedIds(message.content))
  const everyone = mentionsEveryone(message.content)
  const here = mentionsHere(message.content)
  const roleIds = mentionedRoleIds(message.content)
  const holders = roleIds.length
    ? new Set((await db.select({ userId: memberRoles.userId }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
      .where(and(eq(memberRoles.serverId, serverId), inArray(memberRoles.roleId, roleIds)))).map((r) => r.userId))
    : new Set<string>()
  const online = here ? await presenceOf(fastify, members.map((m) => m.id)) : null
  const mentions = (m: (typeof members)[number]) => mentioned.has(m.id)
    || (!m.ignoreEveryone && (everyone || (here && online?.get(m.id)?.status === 'online')))
    || (!m.ignoreRoles && holders.has(m.id))
  // Nobody hears from someone they've blocked (2.10).
  const blockers = await blockersOf(db, message.authorId)
  const participants = message.parentId ? new Set(await threadFollowers(db, message.parentId)) : null
  const now = Date.now()
  const mentionsYou = new Set<string>()
  const recipients = members.filter((m) => {
    if (m.id === message.authorId || blockers.has(m.id)) return false
    // A channel's own level beats the server's (0.7.5).
    const level = m.channelLevel ?? m.level ?? DEFAULT_NOTIFICATION_LEVEL
    if (level === 'nothing') return false
    const you = mentions(m)
    if (you) mentionsYou.add(m.id)
    // Muted, the channel or the server (0.7.5): only mentions, and only at Mentions.
    const muted = (m.channelMutedUntil && m.channelMutedUntil.getTime() > now) || (m.serverMutedUntil && m.serverMutedUntil.getTime() > now)
    if (muted) return you && level === 'mentions'
    // In a thread, replies count like a mention for its followers (3.23).
    if (participants) return participants.has(m.id) || you
    return level === 'all' || you
  })
  if (recipients.length === 0) return

  const [author] = await db.select({ id: user.id, name: sql<string>`coalesce(${serverMembers.nickname}, ${user.name})`, image: sql<string | null>`coalesce(${serverMembers.avatar}, ${avatarOf(user)})` })
    .from(user).leftJoin(serverMembers, and(eq(serverMembers.userId, user.id), eq(serverMembers.serverId, serverId)))
    .where(eq(user.id, message.authorId)).limit(1)
  const resolved = await resolveMentions(db, serverId, [message.content])
  const text = preview(message.content, resolved)

  const pushes: { userId: string; payload: PushPayload; topic: string }[] = []
  // A page's discussion (0.7.4): named by the page, which is a place like the channel.
  const [page] = message.parentId ? await db.select({ title: pages.title }).from(pages).where(eq(pages.threadRootId, message.parentId)).limit(1) : []
  // Telling a large server at once (0.7.5): a batch at a time, letting other
  // work through in between, so sending never waits on it.
  for (const [i, r] of recipients.entries()) {
    if (i && i % 100 === 0) await new Promise((done) => setImmediate(done))
    // Only people who can see the channel (private ones narrow it, 4.1).
    const access = await getChannelAccess(db, r.id, channel.id)
    if (!access || !can(access, Permissions.VIEW_CHANNEL)) continue
    // On their other devices: who and where, never what (0.7.1), in their language (0.9.20)
    const t = wordsFor(r)
    const name = author?.name, where = `#${channel.name}`
    // (an author whose account is gone: whole sentences with "someone" in its place, as a subject or an object)
    const title = name
      ? (page ? t('{{name}} replied about “{{page}}” in {{channel}}', { name, page: page.title, channel: where })
        : message.parentId ? t('{{name}} replied in a thread in {{channel}}', { name, channel: where })
        : mentionsYou.has(r.id) ? t('{{name}} mentioned you in {{channel}}', { name, channel: where }) : t('New message from {{name}} in {{channel}}', { name, channel: where }))
      : (page ? t('Someone replied about “{{page}}” in {{channel}}', { page: page.title, channel: where })
        : message.parentId ? t('Someone replied in a thread in {{channel}}', { channel: where })
        : mentionsYou.has(r.id) ? t('Someone mentioned you in {{channel}}', { channel: where }) : t('New message from someone in {{channel}}', { channel: where }))
    pushes.push({
      userId: r.id,
      topic: pushTopic(channel.id),
      payload: {
        title,
        body: channel.serverName,
        tag: channel.id,
        url: `/channels/${serverId}/${channel.id}${message.parentId ? `?thread=${message.parentId}` : ''}`,
        icon: author?.image ?? null,
      },
    })
    fastify.io.to(userRoom(r.id)).emit(SocketEvents.NOTIFICATION, {
      serverId,
      serverName: channel.serverName,
      channelId: channel.id,
      channelName: channel.name,
      messageId: message.id,
      parentId: message.parentId ?? null,
      author,
      preview: text,
      mentionsYou: mentionsYou.has(r.id),
    })
  }
  void sendPush(fastify, pushes)
}

/**
 * A direct message (2.3) notifies the other person, whatever their
 * per-server levels (their desktop and sound switches still decide what
 * shows), unless they muted the conversation (0.9.18): then no
 * notification, sound or push, as for a muted channel. True if the
 * message was a DM.
 */
async function notifyDirectMessage(fastify: FastifyInstance, message: { id: string; channelId: string; authorId: string; content: string }) {
  const [channel] = await fastify.db.select({ serverId: channels.serverId, isGroup: channels.isGroup, name: channels.name }).from(channels).where(eq(channels.id, message.channelId)).limit(1)
  if (!channel || channel.serverId) return false
  const others = await fastify.db
    .select({ id: user.id, language: user.language })
    .from(dmParticipants)
    .innerJoin(user, eq(dmParticipants.userId, user.id))
    .where(and(eq(dmParticipants.channelId, message.channelId), ne(dmParticipants.userId, message.authorId), isNull(user.deactivatedAt),
      sql`(${dmParticipants.mutedUntil} is null or ${dmParticipants.mutedUntil} <= now())`))
  const [author] = await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user) }).from(user).where(eq(user.id, message.authorId)).limit(1)
  const blockers = await blockersOf(fastify.db, message.authorId)
  const pushes: { userId: string; payload: PushPayload; topic: string }[] = []
  for (const o of others) {
    if (blockers.has(o.id)) continue
    // In their language (0.9.20)
    const t = wordsFor(o)
    pushes.push({
      userId: o.id,
      topic: pushTopic(message.channelId),
      payload: {
        title: author ? t('New message from {{name}}', { name: author.name }) : t('New message from someone'),
        body: channel.isGroup ? channel.name || t('Group') : t('Direct message'),
        tag: message.channelId,
        url: `/dms/${message.channelId}`,
        icon: author?.image ?? null,
      },
    })
    fastify.io.to(userRoom(o.id)).emit(SocketEvents.NOTIFICATION, {
      serverId: null,
      serverName: null,
      channelId: message.channelId,
      // A group (2.8): its name, or "Group" until it has one.
      channelName: channel.isGroup ? channel.name || t('Group') : author?.name ?? t('Direct message'),
      messageId: message.id,
      parentId: null,
      dm: true,
      author,
      preview: preview(message.content, new Map()),
      mentionsYou: false,
    })
  }
  void sendPush(fastify, pushes)
  return true
}
