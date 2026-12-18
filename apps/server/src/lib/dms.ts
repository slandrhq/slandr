import { and, eq, isNotNull } from 'drizzle-orm'
import { channels, dmParticipants, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Two people's conversation key: their ids, sorted and joined. */
export const dmKey = (a: string, b: string) => [a, b].sort().join(':')

/**
 * The direct message between two people (2.3), made if it doesn't exist.
 * The caller checks they may talk (they share a server).
 */
export async function openDm(db: Db, me: string, them: string): Promise<{ channelId: string; created: boolean }> {
  const key = dmKey(me, them)
  const [existing] = await db.select({ id: channels.id }).from(channels).where(eq(channels.dmKey, key)).limit(1)
  if (existing) return { channelId: existing.id, created: false }
  return db.transaction(async (tx) => {
    const [made] = await tx
      .insert(channels)
      .values({ serverId: null, name: 'direct-message', type: 'text', dmKey: key })
      .onConflictDoNothing({ target: channels.dmKey })
      .returning({ id: channels.id })
    // Two people opening it at once: the other request made it.
    if (!made) return { channelId: (await tx.select({ id: channels.id }).from(channels).where(eq(channels.dmKey, key)).limit(1))[0].id, created: false }
    await tx.insert(dmParticipants).values([{ channelId: made.id, userId: me }, { channelId: made.id, userId: them }])
    return { channelId: made.id, created: true }
  })
}

/**
 * Something new was written in a conversation (a message, a forward, a call invitation, a group's event): whoever
 * closed it (0.9.18) has it back on their list. Kept in the row rather than worked out from the newest message, so a
 * message deleted afterwards doesn't hide it again. One update by the conversation's key, usually of no rows; their
 * lists hear of it from the message's own channel:activity or dms:changed.
 */
export async function reopenConversation(db: Db | Tx, channelId: string) {
  await db.update(dmParticipants).set({ closedAt: null }).where(and(eq(dmParticipants.channelId, channelId), isNotNull(dmParticipants.closedAt)))
}
