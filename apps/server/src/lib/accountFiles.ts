import type { FastifyBaseLogger } from 'fastify'
import { eq } from 'drizzle-orm'
import { dataExports, savedGifs, serverMembers, user, type getDb } from '../db/index.js'
import { deleteImage } from './media.js'
import { getStorage, injectedSlowRemove } from './storage.js'
import { gifStillShown } from './storageRefs.js'
import { dropAccountJobs, videoJobsOf } from './videoQueue.js'

type Db = ReturnType<typeof getDb>

/** An account's own files: pictures by their /media/ address, its saved GIFs' the same, the rest by their storage key. */
export interface AccountFiles { media: string[]; gifs: string[]; keys: string[]; videos?: { id: string; original: string }[] }

/**
 * What of an account's is a file and goes with it (0.9.19, part ten): its picture and banner, each server profile's
 * picture and banner, the GIFs it uploaded to its own collection, and its data downloads' zips. Read before the
 * account's rows go (the profiles, saved GIFs and downloads go with them), and removed once it's gone, by every way an
 * account is deleted (deleting your own, an Admin deleting a demo account, an owner deleting a bot). Only what's stored
 * under the account's own id (lib/media.ts, lib/dataExport.ts) is taken: a GIF saved from someone else's message or a
 * server's collection is theirs, and one of its own still posted in a message stays while the message shows it; its
 * videos still waiting their turn (0.9.19, part twelve) are stopped and their originals deleted. What it
 * posted (attachments, a server's emoji, GIFs and sounds) isn't here: it stays, as its messages do. Before 0.9.19 only
 * the picture went, and the rest waited for Instance admin → Storage's cleanup.
 */
export async function filesOfAccount(db: Db, userId: string): Promise<AccountFiles> {
  const [own] = await db.select({ image: user.image, banner: user.banner }).from(user).where(eq(user.id, userId)).limit(1)
  const profiles = await db.select({ avatar: serverMembers.avatar, banner: serverMembers.banner }).from(serverMembers).where(eq(serverMembers.userId, userId))
  const gifs = await db.select({ url: savedGifs.url }).from(savedGifs).where(eq(savedGifs.userId, userId))
  const downloads = await db.select({ key: dataExports.fileKey }).from(dataExports).where(eq(dataExports.userId, userId))
  // Stored under its own id, and nothing else: <kind>/<this account's id>/<random>
  const mine = (prefix: string) => (u: string | null | undefined): u is string => !!u && u.startsWith(`${prefix}${userId}/`)
  return {
    media: [...new Set([own?.image, own?.banner, ...profiles.flatMap((p) => [p.avatar, p.banner])].filter((u) => mine('/media/avatars/')(u) || mine('/media/banners/')(u)))] as string[],
    gifs: [...new Set(gifs.map((g) => g.url).filter(mine('/media/gifs/')))],
    keys: downloads.map((d) => d.key).filter(mine('exports/')),
    // Its videos still waiting their turn (0.9.19, part twelve): their jobs cascade with it, their originals don't
    videos: await videoJobsOf(db, userId),
  }
}

/**
 * Remove them (once the account is gone; a GIF only when nothing shows it any more). Never throws: a file that can't be
 * removed is logged, and left to Storage's cleanup.
 */
export async function removeAccountFiles(db: Db, log: FastifyBaseLogger | null, files: AccountFiles | undefined) {
  if (!files) return
  await injectedSlowRemove()
  for (const url of files.media) await deleteImage(log ? { log } : null, url).catch((err) => log?.warn({ err, url }, 'could not delete a deleted account’s picture'))
  for (const url of files.gifs) {
    const shown = await gifStillShown(db, url).catch(() => true)
    if (!shown) await deleteImage(log ? { log } : null, url).catch((err) => log?.warn({ err, url }, 'could not delete a deleted account’s GIF'))
  }
  for (const key of files.keys) await getStorage().remove(key).catch((err) => log?.warn({ err, key }, 'could not delete a deleted account’s data download'))
  // Its videos' originals, and what they'd have filled in marked failed
  if (files.videos?.length) await dropAccountJobs(db, files.videos).catch((err) => log?.warn({ err }, 'could not remove a deleted account’s waiting videos'))
}
