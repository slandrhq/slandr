import { useCallback, useEffect, useRef, useState } from 'react'
import { FORUM_POSTS_PAGE, type ForumPostRow } from '@slandr/shared'
import { api } from '../../lib/api'
import { addPage, nextOffset, reread as rereadList, rereadCount, type PostPage } from '../../lib/postPages'

/**
 * A forum's or a gallery's posts, page by page (0.10.2), from `url` (the list's address with its filter and order):
 * `load` reads the first page (a filter changed, or Try again), `more` adds the next after the posts shown (Show more,
 * and a gallery's viewer at the last post it has), and `reread` reads again what's shown after a change, in one read.
 * An answer for a filter no longer chosen is dropped.
 */
export function usePostPages<L extends PostPage>(url: string) {
  const [list, setList] = useState<L | null>(null)
  const [failed, setFailed] = useState(false)
  // The list as it is now, for answers that come after it changed; the address it's for now
  const shown = useRef<L | null>(null)
  const current = useRef(url)
  const adding = useRef<Promise<ForumPostRow[] | null> | null>(null)
  useEffect(() => { current.current = url; adding.current = null }, [url])
  const put = (l: L) => { shown.current = l; setList(l) }
  const read = (n: number, offset = 0) => api.get<L>(`${url}${url.includes('?') ? '&' : '?'}limit=${n}${offset ? `&offset=${offset}` : ''}`)

  const load = useCallback(async () => {
    try {
      const next = await read(FORUM_POSTS_PAGE)
      if (current.current !== url) return
      put(next)
      setFailed(false)
    } catch { if (current.current === url) setFailed(true) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // The posts it added (none when there were no more); one press at a time
  const more = useCallback((): Promise<ForumPostRow[] | null> => {
    const have = shown.current
    if (adding.current) return adding.current
    if (!have?.more) return Promise.resolve(null)
    const going = (async () => {
      try {
        const next = await read(FORUM_POSTS_PAGE, nextOffset(have))
        if (current.current !== url) return null
        const { list: grown, added } = addPage(shown.current ?? have, next)
        put(grown)
        setFailed(false)
        return added
      } catch {
        if (current.current === url) setFailed(true)
        return null
      }
    })()
    adding.current = going
    void going.finally(() => { if (adding.current === going) adding.current = null })
    return going
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // After a change: as many as are shown and a few, in one read (lib/refetchSoon keeps it to once every 3 s); the posts
  // heard deleted are left out of any shown past what one read gives
  const reread = useCallback(async (gone?: ReadonlySet<string>) => {
    const asked = rereadCount(shown.current)
    try {
      const fresh = await read(asked)
      if (current.current !== url) return
      put(rereadList(shown.current, fresh, gone))
      setFailed(false)
    } catch { if (current.current === url) setFailed(true) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  return { list, failed, load, more, reread }
}
