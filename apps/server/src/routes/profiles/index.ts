import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { Permissions, ServerProfileSchema, SetNicknameSchema, SocketEvents, issueWords } from '@slandr/shared'
import { serverMembers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { nameRefusal } from '../../lib/safety.js'
import { requireMember, requireMembership } from '../../middleware/serverAccess.js'
import { can, getServerAccess } from '../../lib/access.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { deleteImage } from '../../lib/media.js'
import { serverRoom } from '../../socket/handlers/presence.js'

/** Someone's profile in a server as the app shows it, with their account's beside it. */
export async function serverProfileOf(fastify: FastifyInstance, serverId: string, userId: string) {
  const [row] = await fastify.db
    .select({
      id: user.id, accountName: user.name, accountImage: avatarOf(user), accountBio: user.bio, accountBanner: user.banner, accountBannerColor: user.bannerColor, accountBannerDesign: user.bannerDesign,
      nickname: serverMembers.nickname, avatar: serverMembers.avatar, banner: serverMembers.banner, bannerColor: serverMembers.bannerColor, bannerDesign: serverMembers.bannerDesign, bio: serverMembers.bio,
    })
    .from(serverMembers)
    .innerJoin(user, eq(user.id, serverMembers.userId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)))
    .limit(1)
  if (!row) return null
  return {
    id: row.id,
    // What everyone here sees: the server's own, or the account's.
    name: row.nickname ?? row.accountName,
    image: row.avatar ?? row.accountImage,
    // An uploaded picture wins over a made banner (0.9.21), and the server's own over the account's
    banner: row.banner ?? (row.bannerColor || row.bannerDesign ? null : row.accountBanner),
    bannerColor: row.banner ? null : row.bannerColor ?? (row.accountBanner || row.bannerDesign ? null : row.accountBannerColor),
    bannerDesign: row.banner ? null : row.bannerDesign ?? (row.bannerColor || row.accountBanner ? null : row.accountBannerDesign),
    bio: row.bio ?? row.accountBio,
    accountName: row.accountName,
    // What they set here (null: the account's), for the editor.
    own: { nickname: row.nickname, avatar: row.avatar, banner: row.banner, bannerColor: row.bannerColor, bannerDesign: row.bannerDesign, bio: row.bio },
  }
}

/** Tell everyone in the server (and the person's tabs) about a changed server profile. */
export async function announceServerProfile(fastify: FastifyInstance, serverId: string, userId: string) {
  const profile = await serverProfileOf(fastify, serverId, userId)
  if (profile) fastify.io.to(serverRoom(serverId)).emit(SocketEvents.MEMBER_PROFILE, { serverId, profile })
  return profile
}

// ------------------------------------------------------------------
// A profile for each server (0.7.7): a nickname, and optionally an avatar,
// banner and About of their own, shown only in that server.
// ------------------------------------------------------------------
const profileRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/profiles/:userId  (or me)
  // ----------------------------------------------------------------
  fastify.get('/:userId', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, userId } = request.params as { serverId: string; userId: string }
      const id = userId === 'me' ? request.user!.id : userId
      const profile = await serverProfileOf(fastify, serverId, id)
      if (!profile) return reply.status(404).send({ error: request.t('Not found') })
      // What they set for themselves is theirs to see; everyone else gets the result.
      if (id !== request.user!.id) return reply.send({ profile: { ...profile, own: undefined } })
      const access = await getServerAccess(fastify.db, id, serverId)
      return reply.send({ profile, canChange: !!access && can(access, Permissions.CHANGE_NICKNAME) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/profiles/me  { nickname?, bio?, bannerColor? }
  // Yours, with Change nickname; clearing them is always allowed.
  // ----------------------------------------------------------------
  fastify.put('/me', {
    preHandler: [requireAuth, requireMembership],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const body = ServerProfileSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (body.error.issues[0] && issueWords(body.error.issues[0], request.t)) ?? request.t('Check your profile.') })
      const me = request.user!.id
      const access = await getServerAccess(fastify.db, me, serverId)
      const setting = Object.entries(body.data).some(([, v]) => v !== undefined && v !== null)
      if (setting && (!access || !can(access, Permissions.CHANGE_NICKNAME))) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('This server’s roles don’t let you change your profile here.') })
      }
      // A nickname and a profile here are read by the filters (0.9.12), and a made banner's line of text (0.9.21).
      const refused = await nameRefusal(fastify, { serverId, userId: me, texts: [body.data.nickname, body.data.bio, body.data.bannerDesign?.text], what: body.data.bio || body.data.bannerDesign?.text ? 'profile' : 'nickname', t: request.t })
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      const changes: Partial<typeof serverMembers.$inferInsert> = {}
      if (body.data.nickname !== undefined) changes.nickname = body.data.nickname || null
      if (body.data.bio !== undefined) changes.bio = body.data.bio || null
      if (body.data.bannerColor !== undefined) changes.bannerColor = body.data.bannerColor?.toLowerCase() ?? null
      if (body.data.bannerDesign !== undefined) changes.bannerDesign = body.data.bannerDesign
      if (Object.keys(changes).length) {
        await fastify.db.update(serverMembers).set(changes).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, me)))
      }
      return reply.send({ profile: await announceServerProfile(fastify, serverId, me) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/profiles/:userId  { nickname?, clearProfile? }
  // Someone else's nickname, or their whole server profile cleared: Manage
  // nicknames, and only for people whose roles are below yours.
  // ----------------------------------------------------------------
  fastify.put('/:userId', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, userId } = request.params as { serverId: string; userId: string }
      const body = SetNicknameSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (body.error.issues[0] && issueWords(body.error.issues[0], request.t)) ?? request.t('Check the nickname.') })
      const me = request.user!.id
      const [mine, theirs] = await Promise.all([getServerAccess(fastify.db, me, serverId), getServerAccess(fastify.db, userId, serverId)])
      if (!theirs || theirs.adminView) return reply.status(404).send({ error: request.t('Not found') })
      if (!mine || !can(mine, Permissions.MANAGE_NICKNAMES)) return reply.status(403).send({ error: request.t('Forbidden') })
      if (theirs.rank >= mine.rank) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only for people whose roles are below yours.') })
      // A nickname a moderator gives is read like one someone gives themselves; the moderator is the one who wrote it.
      const refused = body.data.nickname ? await nameRefusal(fastify, { serverId, userId: me, texts: [body.data.nickname], what: 'nickname', t: request.t }) : null
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      const before = await serverProfileOf(fastify, serverId, userId)
      const changes: Partial<typeof serverMembers.$inferInsert> = {}
      if (body.data.nickname !== undefined) changes.nickname = body.data.nickname || null
      if (body.data.clearProfile) Object.assign(changes, { nickname: null, avatar: null, banner: null, bannerColor: null, bannerDesign: null, bio: null })
      if (!Object.keys(changes).length) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Say what to change.') })
      await fastify.db.update(serverMembers).set(changes).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)))
      if (body.data.clearProfile) { await deleteImage(fastify, before?.own.avatar); await deleteImage(fastify, before?.own.banner) }
      await auditServer(fastify.db, {
        actorId: me, serverId, category: 'moderation', action: body.data.clearProfile ? 'member.profile.clear' : 'member.nickname', targetUserId: userId,
        details: { from: before?.own.nickname ?? null, to: body.data.clearProfile ? null : changes.nickname ?? null },
      })
      return reply.send({ profile: await announceServerProfile(fastify, serverId, userId) })
    },
  })
}

export default profileRoutes
