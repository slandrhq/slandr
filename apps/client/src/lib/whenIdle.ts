/**
 * Work for when the page has nothing better to do (0.9.16): the browser's
 * idle callback, with a deadline so it still comes on a busy page, or a
 * short timer where there's none (Safari). Returns what cancels it.
 */
export function whenIdle(fn: () => void, timeout = 2000): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(() => fn(), { timeout })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(fn, 60)
  return () => window.clearTimeout(id)
}
