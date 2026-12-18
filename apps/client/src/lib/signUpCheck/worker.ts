/// <reference lib="webworker" />
import { searcher, type Work } from './hash'

// The sign-up check's worker (0.10.0 k4c3): one share of the range (every `step`th number from `from`), searched until it
// answers. Made by solve.ts with `new Worker(new URL(...), { type: 'module' })`, so a build puts it under /assets/, which
// the web's worker-src 'self' and the desktop app's floor (worker-src <origin>/assets/) both allow. Posts { n } once:
// the number, or null when its share has none.
self.onmessage = (e: MessageEvent<Work>) => {
  const next = searcher(e.data)
  let found: number | null | undefined
  do found = next(50_000)
  while (found === undefined)
  self.postMessage({ n: found })
}
