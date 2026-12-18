import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { channels, user, webhooks, type getDb } from '../db/index.js'
import { builtinRoleId } from './instanceAccess.js'
import { getInstanceSettings } from './instance.js'
import { avatarOf } from './avatar.js'
import { botEmail, hashToken, newToken } from './bots.js'
import { config } from '../config.js'

type Db = ReturnType<typeof getDb>

/**
 * Incoming webhooks (0.8.0). A webhook is a URL that posts to one channel
 * as an author of its own: a bot user (is_bot, is_webhook) that nobody
 * owns and that is a member of nothing. The URL carries the token, so any
 * tool that can POST JSON can use it; only the token's hash is kept.
 */

export const webhookUrl = (id: string, token: string) => `${config.CLIENT_URL}/api/webhooks/${id}/${token}`

/** Make a webhook in a channel: its author user, then the row; the URL is returned once per token. */
export async function createWebhook(db: Db, p: { channelId: string; serverId: string; name: string; createdBy: string }) {
  const settings = await getInstanceSettings(db)
  const authorId = randomUUID()
  const t = newToken()
  return db.transaction(async (tx) => {
    await tx.insert(user).values({
      id: authorId,
      name: p.name,
      email: botEmail(authorId),
      emailVerified: true,
      isBot: true,
      isWebhook: true,
      role: 'member',
      instanceRoleId: await builtinRoleId(tx, 'user'),
      tipsSeen: 'home,guide',
      // The version without anyone accepting it: no aboutAcceptedAt (0.9.19), that's a person's
      aboutAcceptedVersion: settings.aboutVersion,
    })
    const [row] = await tx
      .insert(webhooks)
      .values({ channelId: p.channelId, serverId: p.serverId, userId: authorId, hash: t.hash, prefix: t.prefix, createdBy: p.createdBy })
      .returning()
    return { row, token: t.token }
  })
}

/** A new token for a webhook (the old URL stops working at once). */
export async function resetWebhookToken(db: Db, id: string) {
  const t = newToken()
  const [row] = await db.update(webhooks).set({ hash: t.hash, prefix: t.prefix }).where(eq(webhooks.id, id)).returning()
  return row ? { row, token: t.token } : null
}

/** The webhook a URL's id and token name, if the token is right. Notes the use. */
export async function webhookFromToken(db: Db, id: string, token: string) {
  if (!/^[0-9a-f-]{36}$/.test(id) || typeof token !== 'string' || token.length > 128) return null
  const [row] = await db
    .select({ id: webhooks.id, channelId: webhooks.channelId, serverId: webhooks.serverId, userId: webhooks.userId, name: user.name, deactivatedAt: user.deactivatedAt })
    .from(webhooks)
    .innerJoin(user, eq(user.id, webhooks.userId))
    .where(and(eq(webhooks.id, id), eq(webhooks.hash, hashToken(token))))
    .limit(1)
  if (!row) return null
  await db.update(webhooks).set({ lastUsedAt: new Date(), messageCount: sql`${webhooks.messageCount} + 1` }).where(eq(webhooks.id, id))
  return row
}

/** A channel's webhooks as the settings page shows them: never the token. */
export async function webhooksOf(db: Db, channelId: string) {
  const maker = alias(user, 'maker')
  return db
    .select({
      id: webhooks.id, channelId: webhooks.channelId, name: user.name, image: avatarOf(user), userId: user.id, prefix: webhooks.prefix,
      createdAt: webhooks.createdAt, lastUsedAt: webhooks.lastUsedAt, messageCount: webhooks.messageCount, createdBy: maker.name,
    })
    .from(webhooks)
    .innerJoin(user, eq(user.id, webhooks.userId))
    .leftJoin(maker, eq(maker.id, webhooks.createdBy))
    .where(eq(webhooks.channelId, channelId))
    .orderBy(webhooks.createdAt)
}

/** Whether a channel takes webhooks: a text channel of a server, or (0.9.11) a forum, where each post it sends starts a post. */
export async function webhookChannel(db: Db, serverId: string, channelId: string) {
  const [c] = await db.select({ id: channels.id, type: channels.type, name: channels.name }).from(channels).where(and(eq(channels.id, channelId), eq(channels.serverId, serverId))).limit(1)
  return c && (c.type === 'text' || c.type === 'forum') ? c : null
}
