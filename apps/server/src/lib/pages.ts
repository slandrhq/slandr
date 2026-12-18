import { eq } from 'drizzle-orm'
import { pages, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/**
 * Whether a message is a page's discussion root (0.7.4): it lives in the
 * pages channel to carry the page's thread, but is never edited, deleted,
 * pinned or reported as a message of its own.
 */
export async function isPageRoot(db: Db, messageId: string) {
  const [row] = await db.select({ id: pages.id }).from(pages).where(eq(pages.threadRootId, messageId)).limit(1)
  return !!row
}
