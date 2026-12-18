/**
 * Pictures fetched and decoded ahead of being shown (0.10.2, the gallery's viewer): each kept by its address in a Map,
 * oldest first, so the newest `limit` are held and no more. Decoded pictures are what fills a phone's memory, so the
 * viewer holds a few around where it is rather than every one it has passed.
 */

/** A picture fetched and decoded ahead: the element holding it, and its decode. */
export type Held = { img: Pick<HTMLImageElement, 'src' | 'decode'>; done: Promise<void> }

/**
 * Fetches and decodes `url` ahead, kept in `cache` with `limit` at most: the oldest past it is let go, its download
 * stopped if it's still on its way. Asking again for one that's kept makes it the newest. The answer resolves when the
 * picture is decoded, or couldn't be (or was let go first): a step waiting on it goes on either way.
 */
export function held(cache: Map<string, Held>, limit: number, url: string | null | undefined, make: () => Held['img'] = () => new Image()): Promise<void> {
  if (!url) return Promise.resolve()
  let h = cache.get(url)
  if (h) { cache.delete(url); cache.set(url, h); return h.done }
  const img = make()
  img.src = url
  h = { img, done: img.decode().catch(() => {}) }
  cache.set(url, h)
  for (const [key, old] of cache) {
    if (cache.size <= limit) break
    cache.delete(key)
    old.img.src = ''
  }
  return h.done
}

/** Lets every held picture go (the viewer closing). */
export function release(cache: Map<string, Held>) {
  for (const h of cache.values()) h.img.src = ''
  cache.clear()
}
