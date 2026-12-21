import type { FastifyInstance } from 'fastify'
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { SocketEvents } from '@slandr/shared'
import { auditLog, badges, channels, reports, serverTours, servers, withLongStatements } from '../db/index.js'
import { deleteImage } from './media.js'
import { auditServer } from './audit.js'
import { serverRoom } from '../socket/handlers/presence.js'
import { endInvites, isCallChannel, voiceChannelDeleted } from './voice.js'
import { removeAttachmentsIn } from './attachments.js'
import { dropTourJobs } from './videoQueue.js'
import { allowedToDelete, beforeDeleting } from './deletions.js'
import { chunksOf } from './chunks.js'
import { removeReportFiles } from './reports.js'
import { heldUp, noEmptying, onlyDeletion, SERVER_GOING_MS } from './channelDeletion.js'
import { forgetPublicServers } from './publicServers.js'
import { removeServerThemeFiles } from './serverThemes.js'

/**
 * How long deleting a server's row (and everything that cascades from it) may take: as long as it needs, as before
 * 0.10.0. A server with a million messages took 6 minutes on a lane (F7), and a statement ended partway keeps nothing,
 * so any limit would leave a big enough server one that can't be deleted.
 */
export const SERVER_DELETE_SECONDS = 0
const SERVER_DELETE_TRIES = 5

/**
 * A deleted server's audit entries that stay, as the instance's (0.10.0, F7, W11-11): its deletion itself, and what an
 * instance Admin did to it from Instance admin (a lock set or cleared, a look inside, a demo turned on or off, Find a
 * server's approvals, refusals and removals and its age mark), and anything marked as done by an Admin there (byAdmin:
 * a message deleted, a member removed or banned, an owner's title reset from an Admin's look). Each keeps the server's
 * name in its details, and goes after its two years (lib/retention.ts). The rest of the server's log goes with it:
 * "anything belonging to a server goes sooner if the server is deleted" (slandr.app's privacy policy), except what a
 * module's guard holds (a legal hold), which stays as the instance's too.
 */
export const KEPT_WHEN_SERVER_GOES = [
  'server.delete', 'lock.set', 'lock.clear', 'server.admin-view', 'server.demo', 'server.demo-off',
  'server.public.approve', 'server.public.decline', 'server.public.remove', 'server.public.age-restricted', 'server.owner-title-reset',
]

/** The server's own audit entries that may go with it: all but KEPT_WHEN_SERVER_GOES and an Admin's, each asked of the guards. */
async function auditEntriesGoing(fastify: FastifyInstance, serverId: string, actorId: string) {
  const rows = await fastify.db.select({ id: auditLog.id }).from(auditLog)
    .where(and(eq(auditLog.serverId, serverId), notInArray(auditLog.action, KEPT_WHEN_SERVER_GOES), sql`coalesce(${auditLog.details}->>'byAdmin', '') <> 'true'`))
  const going: string[] = []
  for (const some of chunksOf(rows)) going.push(...(await allowedToDelete(some, { kind: 'audit', actorId, reason: 'deleted', serverId })).map((r) => r.id))
  return going
}

/**
 * Delete a server for good: its roles, members, channels and messages
 * cascade. Recorded first (the entry keeps its name), then everyone in it
 * hears it's gone, their sockets leave its rooms and its calls end. False when there was no such server.
 *
 * Asked again while it's being deleted (1.0.1), it's one deletion: in the same process the second joins the first, and
 * holds no connection of its own.
 */
export function deleteServer(fastify: FastifyInstance, serverId: string, actorId: string, { byAdmin = false } = {}): Promise<boolean> {
  const key = serverId.toLowerCase()
  const under = beingDeleted.get(key)
  if (under) return under
  const all = deleteIt(fastify, serverId, actorId, byAdmin).finally(() => beingDeleted.delete(key))
  beingDeleted.set(key, all)
  return all
}
// The servers being deleted in this process
const beingDeleted = new Map<string, Promise<boolean>>()

async function deleteIt(fastify: FastifyInstance, serverId: string, actorId: string, byAdmin: boolean) {
  const serverChannels = await fastify.db.select({ id: channels.id, type: channels.type }).from(channels).where(eq(channels.serverId, serverId))
  await beforeDeleting({ kind: 'server', ids: [serverId], serverId, actorId, reason: 'deleted' })
  await auditServer(fastify.db, { actorId, serverId, category: 'servers', action: 'server.delete', details: byAdmin ? { byAdmin: true } : {} })
  for (const c of serverChannels) if (isCallChannel(c.type)) await endInvites(fastify, c.id)
  // Every file in it, from storage (the rows go with it).
  await removeAttachmentsIn(fastify.db, serverChannels.map((c) => c.id), fastify.log)
  // Its reports go with it (they cascade), and the pictures they kept (0.9.18) after them
  const itsReports = (await fastify.db.select({ id: reports.id }).from(reports).where(eq(reports.serverId, serverId))).map((r) => r.id)
  // Its own themes' fonts (0.9.18, part ten; the rows cascade)
  await removeServerThemeFiles(fastify, serverId)
  // A tour video still waiting its turn (0.9.19, part twelve): stopped, its original deleted
  await dropTourJobs(fastify.db, serverId, { failed: true })
  // Its tour video and poster (0.9.19; the row cascades)
  const [tour] = await fastify.db.select({ videoUrl: serverTours.videoUrl, posterUrl: serverTours.posterUrl }).from(serverTours).where(eq(serverTours.serverId, serverId)).limit(1)
  // Its badges' pictures (0.9.19, part nine; the rows cascade)
  const badgePictures = (await fastify.db.select({ picture: badges.picture }).from(badges).where(eq(badges.serverId, serverId))).map((b) => b.picture)
  // Its audit log (0.10.0, F7, W11-11): found here and deleted once the server is gone, so a server that fails to go keeps
  // its log. An entry written while the row is being deleted waits on it and fails; one written in the moment between
  // this and that stays, as the instance's
  const entriesGoing = await auditEntriesGoing(fastify, serverId, actorId)
  // One statement for everything in it (its channels' messages, reactions and the rest cascade): not held to a request's
  // 30 s (0.10.0, F7: db/index.ts)
  // (1.0.1: after the batch under way of a channel of it that's being deleted, noEmptying; and again when Postgres ends it
  // for a change of permissions, a role's or the order's that held what it wanted: its files are gone by now, so giving up
  // would leave a server without them.
  // While another process deletes it, the connection is given back and this asks again, which is no try: null)
  const deleted = () => withLongStatements(SERVER_DELETE_SECONDS, async (db) => {
    for (let tries = 1; ; tries++) {
      try {
        return await db.transaction(async (tx) => {
          if (!(await onlyDeletion(tx, serverId))) return null
          await noEmptying(tx, serverId)
          return tx.delete(servers).where(eq(servers.id, serverId))
            .returning({ iconUrl: servers.iconUrl, bannerUrl: servers.bannerUrl, searchImage: servers.searchImage, cardUrl: servers.cardUrl })
        })
      } catch (err) { if (!heldUp(err) || tries >= SERVER_DELETE_TRIES) throw err }
    }
  })
  let rows = await deleted()
  while (!rows) {
    await new Promise((go) => setTimeout(go, SERVER_GOING_MS))
    rows = await deleted()
  }
  const [gone] = rows
  if (!gone) return false
  for (const some of chunksOf(entriesGoing)) await fastify.db.delete(auditLog).where(inArray(auditLog.id, some))
  // "This instance has a public server" is asked again: this may have been the last (Find a server, the landing page)
  forgetPublicServers()
  for (const url of [gone.iconUrl, gone.bannerUrl, gone.searchImage, gone.cardUrl, tour?.videoUrl, tour?.posterUrl, ...badgePictures]) await deleteImage(fastify, url)
  await removeReportFiles(fastify, itsReports)
  fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_DELETED, { serverId })
  fastify.io.in(serverRoom(serverId)).socketsLeave([serverRoom(serverId), ...serverChannels.map((c) => `channel:${c.id}`)])
  // Anyone in its voice channels is disconnected.
  for (const c of serverChannels) if (isCallChannel(c.type)) await voiceChannelDeleted(fastify, c.id, serverId)
  return true
}
