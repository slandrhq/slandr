import { FORUM_POSTS_PAGE, FORUM_POSTS_READ_MOST, type ForumPostRow } from '@slandr/shared'

/**
 * A forum's or a gallery's list of posts, page by page (0.10.2: Show more asked for the first page again every time,
 * since 0.9.11). What's here is the arithmetic, apart from React: what Show more adds, and what a read again after a
 * change (someone posted, replied, renamed, deleted) keeps.
 */
export type PostPage = { posts: ForumPostRow[]; more: boolean }

/** The next page's place: after every post shown. */
export const nextOffset = (have: PostPage | null) => have?.posts.length ?? 0

/** The next page added after the posts shown; one already there (the list moved since it was read) isn't added twice. */
export function addPage<L extends PostPage>(have: L, next: L): { list: L; added: ForumPostRow[] } {
  const ids = new Set(have.posts.map((p) => p.id))
  const added = next.posts.filter((p) => !ids.has(p.id))
  return { list: { ...next, posts: [...have.posts, ...added] }, added }
}

/** A read again asks for this many more than are shown, so posts that arrived since don't push shown ones out of it. */
export const REREAD_MARGIN = 10

/** How many a read again asks for: as many as are shown and a few (a page at least), up to the most one read gives. */
export const rereadCount = (have: PostPage | null) => Math.min(FORUM_POSTS_READ_MOST, Math.max(FORUM_POSTS_PAGE, (have?.posts.length ?? 0) + REREAD_MARGIN))

/**
 * The list read again after a change: the fresh posts down to the last of those that were shown (so a post that arrived
 * since is there, and a post closed or deleted since goes, while none that weren't shown are added); then, when more were
 * shown than one read gives, the ones shown after that last one, less any now among the fresh ones and any deleted since.
 */
export function reread<L extends PostPage>(have: L | null, fresh: L, gone: ReadonlySet<string> = new Set()): L {
  if (!have) return fresh
  const shown = new Set(have.posts.map((p) => p.id)), ids = new Set(fresh.posts.map((p) => p.id))
  let last = -1
  fresh.posts.forEach((p, i) => { if (shown.has(p.id)) last = i })
  const head = fresh.posts.slice(0, Math.max(FORUM_POSTS_PAGE, last + 1))
  const cut = head.length < fresh.posts.length
  const after = last < 0 ? have.posts.length : have.posts.findIndex((p) => p.id === fresh.posts[last].id) + 1
  const past = fresh.more && !cut ? have.posts.slice(after).filter((p) => !ids.has(p.id) && !gone.has(p.id)) : []
  return { ...fresh, posts: [...head, ...past], more: cut || (past.length ? have.more : fresh.more) }
}
