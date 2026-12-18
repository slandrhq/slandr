import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, count, desc, eq, isNotNull, isNull, or } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { BOT_TOKEN_PREFIX, InstancePermissions, hasInstanceAccess } from '@slandr/shared'
import { botTokens, serverMembers, user, type getDb } from '../db/index.js'
import { builtinRoleId } from './instanceAccess.js'
import { getInstanceSettings } from './instance.js'
import { avatarOf } from './avatar.js'
import { limits } from './entitlements.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Bot accounts (0.8.0). A bot is a row in `user` with is_bot set: it holds
 * roles, memberships and messages like anyone, so every route and socket
 * handler works for it unchanged. What differs is how it gets in: never a
 * password, passkey or provider, only a token (bot_tokens), presented as
 * `Authorization: Bearer slandr_…` or `auth: { token }` on the socket.
 * Its "session" is the token: the id `token:<tokenId>` stands in for a
 * session id, and isSessionActive (lib/access.ts) checks the token instead.
 */

// A reserved domain (RFC 2606): no mail is ever sent there, and no person
// can sign up with such an address.
export const BOT_EMAIL_DOMAIN = 'bot.invalid'
export const botEmail = (id: string) => `${id}@${BOT_EMAIL_DOMAIN}`

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** A new token: the prefix plus 40 random characters; only its hash is stored. */
export function newToken() {
  const token = BOT_TOKEN_PREFIX + randomBytes(30).toString('base64url')
  return { token, hash: hashToken(token), prefix: token.slice(0, BOT_TOKEN_PREFIX.length + 6) }
}

export const looksLikeToken = (s: unknown): s is string => typeof s === 'string' && s.startsWith(BOT_TOKEN_PREFIX) && s.length < 128

/** The token from a request's Authorization header, if it carries one. */
export function bearerToken(headers: { authorization?: string | string[] }) {
  const h = headers.authorization
  const value = Array.isArray(h) ? h[0] : h
  if (!value) return null
  const m = /^Bearer\s+(\S+)$/i.exec(value.trim())
  return m && looksLikeToken(m[1]) ? m[1] : null
}

export const tokenSessionId = (tokenId: string) => `token:${tokenId}`
export const tokenIdOf = (sessionId: string | null | undefined) => (sessionId?.startsWith('token:') ? sessionId.slice('token:'.length) : null)

/**
 * The account a token stands for, or null: unknown, revoked, or not a bot's
 * or a demo account's (0.9.19: the seed tool posts as the showcase's cast
 * with tokens kept here too). `kind` says which. A deactivated account is
 * returned (its deactivatedAt set), so the request is refused the way a
 * deactivated person's is. Notes the use, to the minute.
 */
// A bot's owner (0.10.0, S63): a bot whose owner is being deleted (erasingAt, lib/erasure.ts) is refused at once
const owner = alias(user, 'owner')

export async function accountFromToken(db: Db, token: string) {
  if (!looksLikeToken(token)) return null
  const [row] = await db
    .select({
      tokenId: botTokens.id, lastUsedAt: botTokens.lastUsedAt,
      id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified, role: user.role, deactivatedAt: user.deactivatedAt,
      isBot: user.isBot, demoAt: user.demoAt,
    })
    .from(botTokens)
    .innerJoin(user, eq(user.id, botTokens.botId))
    .leftJoin(owner, eq(owner.id, user.botOwnerId))
    .where(and(eq(botTokens.hash, hashToken(token)), isNull(botTokens.revokedAt), isNull(owner.erasingAt)))
    .limit(1)
  if (!row || (!row.isBot && !row.demoAt)) return null
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await db.update(botTokens).set({ lastUsedAt: new Date() }).where(eq(botTokens.id, row.tokenId))
  }
  return { ...row, kind: row.isBot ? ('bot' as const) : ('demo' as const) }
}

/**
 * Whether a token still works: not revoked, its account not deactivated or gone, and still a bot or a demo account
 * (one turned back into an ordinary account loses its tokens, and this stops them even before that).
 */
export async function isTokenActive(db: Db, tokenId: string) {
  const [row] = await db
    .select({ id: botTokens.id })
    .from(botTokens)
    .innerJoin(user, eq(user.id, botTokens.botId))
    .leftJoin(owner, eq(owner.id, user.botOwnerId))
    .where(and(eq(botTokens.id, tokenId), isNull(botTokens.revokedAt), isNull(user.deactivatedAt), or(eq(user.isBot, true), isNotNull(user.demoAt)), isNull(owner.erasingAt)))
    .limit(1)
  return !!row
}

/** Whether this account is a bot. */
export async function isBot(db: Db | Tx, userId: string) {
  const [row] = await db.select({ isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
  return !!row?.isBot
}

/** The bot's owner, or null for a person (or an unknown id). */
export async function ownerOf(db: Db, botId: string) {
  const [row] = await db.select({ ownerId: user.botOwnerId, isBot: user.isBot }).from(user).where(eq(user.id, botId)).limit(1)
  return row?.isBot ? row.ownerId : null
}

/**
 * Make a bot for this account: a user that never signs in, with the User
 * instance role (bots hold no instance permissions and can't own servers),
 * nothing left to accept (About <instance>, the hints) and no email to
 * confirm. Returns null when the account is at the instance's limit.
 */
export async function createBot(db: Db, ownerId: string, input: { name: string; bio?: string | null }) {
  const settings = await getInstanceSettings(db)
  // The instance's number for each account, or a module's grant (lib/entitlements.ts).
  const { 'account.bots': allowed } = await limits(db, ['account.bots'], { userId: ownerId })
  const [{ owned }] = await db.select({ owned: count() }).from(user).where(and(eq(user.botOwnerId, ownerId), eq(user.isBot, true)))
  if (owned >= allowed) return null
  const id = randomUUID()
  const [bot] = await db
    .insert(user)
    .values({
      id,
      name: input.name,
      email: botEmail(id),
      emailVerified: true,
      bio: input.bio || null,
      isBot: true,
      botOwnerId: ownerId,
      role: 'member',
      instanceRoleId: await builtinRoleId(db, 'user'),
      tipsSeen: 'home,guide',
      // The version without anyone accepting it: no aboutAcceptedAt (0.9.19), that's a person's
      aboutAcceptedVersion: settings.aboutVersion,
    })
    .returning()
  return bot
}

/** A new token for a bot; the token itself is returned once, here. */
export async function makeToken(db: Db, botId: string) {
  const t = newToken()
  const [row] = await db.insert(botTokens).values({ botId, hash: t.hash, prefix: t.prefix }).returning()
  return { token: t.token, row }
}

/** A bot as its owner sees it: with its tokens (never the tokens themselves) and where it is. */
export const botFields = {
  id: user.id,
  name: user.name,
  image: avatarOf(user),
  bio: user.bio,
  createdAt: user.createdAt,
  deactivatedAt: user.deactivatedAt,
  ownerId: user.botOwnerId,
  public: user.botPublic,
}

/**
 * Whether this account may add this bot to a server it manages (0.10.0, S7): a public bot, anyone; otherwise its owner,
 * or an instance Admin who holds Manage users.
 */
export const mayAddBot = (who: { id: string; instance?: Parameters<typeof hasInstanceAccess>[0] }, bot: { public: boolean; ownerId: string | null }) =>
  bot.public || bot.ownerId === who.id || hasInstanceAccess(who.instance, InstancePermissions.MANAGE_USERS)

export async function botsOf(db: Db, ownerId: string) {
  const bots = await db.select(botFields).from(user).where(and(eq(user.botOwnerId, ownerId), eq(user.isBot, true))).orderBy(user.createdAt)
  const ids = bots.map((b) => b.id)
  if (ids.length === 0) return []
  const tokens = await db
    .select({ id: botTokens.id, botId: botTokens.botId, prefix: botTokens.prefix, createdAt: botTokens.createdAt, lastUsedAt: botTokens.lastUsedAt })
    .from(botTokens)
    .where(and(isNull(botTokens.revokedAt)))
    .orderBy(desc(botTokens.createdAt))
  const servers = await db.select({ botId: serverMembers.userId, n: count() }).from(serverMembers).groupBy(serverMembers.userId)
  const serverCount = new Map(servers.map((s) => [s.botId, s.n]))
  return bots.map((b) => ({
    ...b,
    tokens: tokens.filter((t) => t.botId === b.id).map(({ botId: _omit, ...t }) => t),
    servers: serverCount.get(b.id) ?? 0,
  }))
}
