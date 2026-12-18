import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { FILTER_WORDS_MAX, FilterWordSchema } from '@slandr/shared'

// Ready-made lists (0.9.12): files beside the app, in the server's lists
// folder (or LISTS_DIR). Each says where its words come from and under
// what licence. Nothing is fetched while the instance runs: a list is
// there because the release (or whoever runs the instance) put it there.

const ListFileSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(60),
  version: z.string().min(1).max(40),
  source: z.string().min(1).max(300),
  licence: z.string().min(1).max(200),
  // How a filter made from it starts out
  loose: z.boolean().default(true),
  // (ten times what a filter holds, 0.10.0: words a filter wouldn't take are passed over below; the lists Slandr ships are far under)
  words: z.array(z.string()).min(1).max(10 * FILTER_WORDS_MAX),
})
export type ListFile = z.infer<typeof ListFileSchema>

// Beside the app: `lists/` next to `dist/` in the image (the server is one bundled file there, dist/app.js), and
// next to `src/` when run from source (this file is src/lib/readyLists.ts).
function dir() {
  if (process.env.LISTS_DIR) return process.env.LISTS_DIR
  const here = path.dirname(fileURLToPath(import.meta.url))
  return [path.resolve(here, '../lists'), path.resolve(here, '../../lists')].find((d) => existsSync(d)) ?? path.resolve(here, '../lists')
}

let kept: { stamp: string; lists: ListFile[] } | null = null

/** The lists present, by name. A file that isn't a list is passed over. */
export function readyLists(): ListFile[] {
  let names: string[]
  try { names = readdirSync(dir()).filter((n) => n.endsWith('.json')).sort() } catch { return [] }
  const stamp = names.map((n) => { try { const s = statSync(path.join(dir(), n)); return `${n}:${s.mtimeMs}:${s.size}` } catch { return n } }).join('|')
  if (kept?.stamp === stamp) return kept.lists
  const lists: ListFile[] = []
  for (const n of names) {
    try {
      const parsed = ListFileSchema.safeParse(JSON.parse(readFileSync(path.join(dir(), n), 'utf8')))
      if (!parsed.success) continue
      // Only what a filter can hold: words a filter would take, once each, up to its limit.
      const seen = new Set<string>()
      const words = parsed.data.words.map((w) => FilterWordSchema.safeParse(w)).flatMap((w) => (w.success ? [w.data] : []))
        .filter((w) => !seen.has(w.toLowerCase()) && !!seen.add(w.toLowerCase())).slice(0, FILTER_WORDS_MAX)
      if (words.length) lists.push({ ...parsed.data, words })
    } catch { /* not a list */ }
  }
  kept = { stamp, lists }
  return lists
}

export const readyList = (id: string) => readyLists().find((l) => l.id === id) ?? null
