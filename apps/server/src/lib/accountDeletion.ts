import { APIError } from 'better-auth/api'
import { and, eq, sql } from 'drizzle-orm'
import type { Translate } from '@slandr/shared'
import { getDb, servers, user as userTable } from '../db/index.js'
import { filesOfAccount, removeAccountFiles, type AccountFiles } from './accountFiles.js'
import { authEvents } from './authEvents.js'
import { beforeDeleting } from './deletions.js'
import type { PersonFlags } from './events.js'
import { keepBansOfDeleted } from './evasion.js'
import { askerT } from './i18n.js'
import { rehomeSoon, serversOf } from './reports.js'
import { flagsBeforeGoing, tellAccountGone } from './tell.js'
import { forgetSeen } from './outgoingSeen.js'

/**
 * Deleting an account (factored out of lib/auth.ts in 0.9.21): what Better Auth's POST /api/auth/delete-user runs before
 * and after it deletes the row (deleteUser's beforeDelete and afterDelete), and what the erasure job runs when it
 * deletes an account itself, after deleting everything it posted (lib/erasure.ts). Both go the same way:
 *  - before: refused for someone who still owns servers (409, `ownedServers`), or while a deletion guard holds the
 *    account (423, DELETION_HELD); then what goes with the account is read (its servers, for reports to move on; what
 *    it was, for the bus; its files), and each ban that still holds on it is kept (lib/evasion.ts), last;
 *  - after: its files are removed, reports move on, the sockets hear accountDeleted, and the bus account.gone.
 */

/** Slandr's refusals here, in the words of whoever is asking (lib/i18n.ts's withAsker); the erasure job asks in English */
const t: Translate = (key, options) => askerT()(key, options)

// An account's servers, read before it's deleted (its memberships cascade), for rehomeSoon after (0.9.18)
const serversBeforeDeleting = new Map<string, string[]>()
// …and what the account was (0.9.19), for the bus's account.gone once it has gone: read only while a module listens
const flagsBeforeDeleting = new Map<string, PersonFlags | null>()
// …and its own files (0.9.19, part ten): its banner, server profiles' pictures and banners, saved GIFs, data downloads (lib/accountFiles.ts)
const filesBeforeDeleting = new Map<string, AccountFiles>()
// …and its bots (0.10.0, S63), which go with it (bot_owner_id cascades), each with its servers: their connections close
// and the servers hear them leave, as Delete bot does
const botsBeforeDeleting = new Map<string, { id: string; serverIds: string[] }[]>()

/** Before the account's row goes: the refusals, then what's read and kept (see above). Throws an APIError to refuse. */
export async function beforeAccountDelete(user: { id: string }) {
  const owned = await getDb()
    .select({ id: servers.id, name: servers.name })
    .from(servers)
    .where(eq(servers.ownerId, user.id))

  if (owned.length > 0) {
    throw new APIError('CONFLICT', {
      message: t('Delete or transfer the servers you own before deleting your account.'),
      ownedServers: owned,
    })
  }
  // A say before deleting (0.9.1): a module may hold it.
  try {
    await beforeDeleting({ kind: 'account', ids: [user.id], actorId: user.id, reason: 'deleted' })
  } catch (err) {
    throw new APIError('LOCKED', { message: err instanceof Error ? err.message : t('This account can’t be deleted right now.'), code: 'DELETION_HELD' })
  }
  // Read only once the deletion will go ahead, so a refused one leaves nothing behind
  serversBeforeDeleting.set(user.id, await serversOf(null, user.id, getDb()))
  flagsBeforeDeleting.set(user.id, await flagsBeforeGoing(getDb(), user.id))
  filesBeforeDeleting.set(user.id, await filesOfAccount(getDb(), user.id))
  const bots = await getDb().select({ id: userTable.id }).from(userTable).where(and(eq(userTable.botOwnerId, user.id), eq(userTable.isBot, true)))
  botsBeforeDeleting.set(user.id, await Promise.all(bots.map(async (b) => ({ id: b.id, serverIds: await serversOf(null, b.id, getDb()) }))))
  // Banned somewhere (0.9.18, part four): each ban that still holds is kept, with its name and what it keeps,
  // until it ends (decided 2026-10-21), so deleting the account doesn't escape it. Last, when nothing holds it;
  // in one transaction (a failure leaves the bans as they were), and undone at start-up if the delete then fails
  await keepBansOfDeleted(getDb(), user.id)
  await releaseMessages(getDb(), user.id)
}

/** How many of an account's messages are let go of in one statement, before the account goes */
export const RELEASE_BATCH = 5_000

/**
 * An account's messages let go of (their author none: "Deleted User"), a batch at a time, just before its row goes
 * (0.10.0, F7). The row's delete does the same itself, in one statement, which for an account with a million messages
 * took 37 s on a lane, past the 30 s a request's statement is given (db/index.ts), so such an account couldn't be
 * deleted. Nothing else changes: those are the columns the delete would set to null. (Should the delete then fail,
 * they stay let go of, as they would have been.)
 */
export async function releaseMessages(db: ReturnType<typeof getDb>, userId: string) {
  for (;;) {
    const r = await db.execute(sql`update messages set author_id = null where id in (select id from messages where author_id = ${userId} limit ${RELEASE_BATCH})`)
    if ((r.rowCount ?? 0) < RELEASE_BATCH) return
  }
}

/**
 * After the row went. Their files go with them: the picture, and (0.9.19) the banner, server profiles' pictures and
 * banners and data downloads, read before the rows went.
 */
export async function afterAccountDelete(deleted: { id: string; image?: string | null }) {
  // Its connections close everywhere, and its bots' (0.10.0, S63; socket/index.ts), first: right after the rows went,
  // not after its files (removing them can take a while on a slow disk, and the sockets heard everything meanwhile)
  const serverIds = serversBeforeDeleting.get(deleted.id) ?? []
  authEvents.emit('accountDeleted', { userId: deleted.id, serverIds, bots: botsBeforeDeleting.get(deleted.id) ?? [] })
  botsBeforeDeleting.delete(deleted.id)
  // A webhook they answered for asks again, and finds nobody (1.0.0 fix round 3, read 2 N2: its created_by is null now;
  // lib/outgoing.ts's 5-second list of webhooks may still name them, and asking about them finds no account)
  forgetSeen()
  await removeAccountFiles(getDb(), null, filesBeforeDeleting.get(deleted.id) ?? { media: deleted.image ? [deleted.image] : [], gifs: [], keys: [] })
  filesBeforeDeleting.delete(deleted.id)
  // Reports about whoever is now a server's only moderator go to the Admins (0.9.18): the servers were read before
  // the memberships went with the account
  rehomeSoon(serverIds)
  serversBeforeDeleting.delete(deleted.id)
  void tellAccountGone(getDb(), deleted.id, 'deleted', flagsBeforeDeleting.get(deleted.id) ?? null)
  flagsBeforeDeleting.delete(deleted.id)
}
