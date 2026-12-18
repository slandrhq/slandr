import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import { tk } from '@slandr/shared'
import { Refusal } from './i18n.js'

/**
 * Every font a theme brings is decoded and encoded again before it's kept (0.9.18, part ten):
 * WOFF2 to its font tables with Google's woff2 decoder, a look at the tables' directory, and the tables encoded to WOFF2
 * again, which is what's stored and served. A file that doesn't survive the round trip is refused ("isn't a usable
 * WOFF2 font"). It covers server uploads, Admins' installs and the fonts in an imported server archive; fonts stored
 * before this keep their files.
 *
 * What this does: a font reaches readers only as tables the decoder could read and the encoder wrote again, so a
 * malformed container, data hidden around the tables, or a file that only claims to be WOFF2 is stopped here, and a
 * browser's own font sanitizer sees a cleanly made file. What it doesn't: the tables' contents (glyph programs, hinting,
 * layout) pass through as they are; checking those is a full table sanitizer's job (OTS, as Chromium and Firefox run
 * it), left for 0.10.0's review.
 *
 * The decoder and encoder are `wawoff2` (MIT, Google's woff2 compiled to WebAssembly, no native build). They run off
 * the event loop in a worker thread, one upload's fonts at a time, with a memory ceiling and a time limit.
 */
const require = createRequire(import.meta.url)
const WAWOFF2 = require.resolve('wawoff2')

/**
 * A decoded font larger than this is refused, first by what its WOFF2 header says it decodes to (totalSfntSize), before
 * anything is decoded, then by what it really decoded to. Candr's eighteen packs' fonts decode to 0.44 MB at the most.
 */
export const MAX_DECODED = 4 * 1024 * 1024
/** One upload's fonts, all of them: past this the worker is stopped and the fonts refused */
const TIME_LIMIT_MS = 20_000

export type Recoded = { ok: true; bytes: Buffer } | { ok: false }

// The worker: decode, check the table directory, encode, and decode once more to be sure what's kept reads back
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads')
const woff2 = require(workerData.lib)
const MAX = workerData.max
// The sfnt's own directory, as a font is laid out: its version, how many tables, each table inside the file
function tablesOk(ttf) {
  if (ttf.length < 12 || ttf.length > MAX) return false
  const v = ttf.readUInt32BE(0)
  if (v !== 0x00010000 && v !== 0x4f54544f && v !== 0x74727565) return false
  const n = ttf.readUInt16BE(4)
  if (n < 1 || n > 64 || 12 + n * 16 > ttf.length) return false
  const seen = new Set()
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16
    const tag = ttf.toString('latin1', at, at + 4)
    const offset = ttf.readUInt32BE(at + 8), length = ttf.readUInt32BE(at + 12)
    if (seen.has(tag) || offset + length > ttf.length) return false
    seen.add(tag)
  }
  // A font the browser can draw names its glyph count (maxp) and its character map (cmap)
  return seen.has('maxp') && seen.has('cmap')
}
parentPort.on('message', async (files) => {
  const out = []
  for (const data of files) {
    try {
      const ttf = Buffer.from(await woff2.decompress(new Uint8Array(data)))
      if (!tablesOk(ttf)) { out.push(null); continue }
      const again = Buffer.from(await woff2.compress(new Uint8Array(ttf)))
      const back = Buffer.from(await woff2.decompress(new Uint8Array(again)))
      out.push(tablesOk(back) ? again : null)
    } catch {
      out.push(null)
    }
  }
  parentPort.postMessage(out)
})
`

/** The server is checking as many fonts as it takes now: try again in a minute (503, Retry-After 60) */
export class FontsBusy extends Refusal {
  constructor() { super(tk('Slandr is busy checking fonts; try again in a minute.')) }
}
/** Uploads waiting behind the one being checked, at most; and how long one waits before it's told to come back */
const MOST_WAITING = 3
const WAIT_LIMIT_MS = 45_000
/** What WOFF2's header says the font decodes to (totalSfntSize, at byte 16), or null where there's no header */
export const declaredSize = (font: Buffer) => (font.length >= 48 && font.readUInt32BE(0) === 0x774f4632 ? font.readUInt32BE(16) : null)

// One upload's fonts at a time across the server, a few waiting behind it, one at a time for each account
let queue: Promise<unknown> = Promise.resolve()
let waiting = 0
const accounts = new Set<string>()
/** Workers started, for the tests: a font refused by its header never starts one */
export const recodeStats = { workers: 0 }

/**
 * Decode and encode each font again, in order; a font that doesn't survive is `{ ok: false }`. Throws FontsBusy when
 * three uploads wait already, when this account's last one is still being checked, or when the wait runs past its limit.
 */
export function recodeFonts(fonts: Buffer[], { account }: { account?: string } = {}): Promise<Recoded[]> {
  if (!fonts.length) return Promise.resolve([])
  // Refused by its header, before anything is decoded or waits: one that says it decodes past the limit
  const heads = fonts.map((f) => declaredSize(f))
  const fit = heads.map((n) => n !== null && n <= MAX_DECODED && n >= 12)
  if (!fit.some(Boolean)) return Promise.resolve(fonts.map(() => ({ ok: false as const })))
  if (waiting >= MOST_WAITING || (account && accounts.has(account))) return Promise.reject(new FontsBusy())
  waiting++
  if (account) accounts.add(account)
  const asked = Date.now()
  const run = queue.then(async () => {
    waiting--
    if (Date.now() - asked > WAIT_LIMIT_MS) throw new FontsBusy()
    const kept = fonts.filter((_, i) => fit[i])
    const done = await recodeNow(kept)
    let k = 0
    return fit.map((ok) => (ok ? done[k++] : { ok: false as const }))
  }).finally(() => { if (account) accounts.delete(account) })
  queue = run.catch(() => undefined)
  return run
}

function recodeNow(fonts: Buffer[]): Promise<Recoded[]> {
  return new Promise((resolve) => {
    const refuse = () => resolve(fonts.map(() => ({ ok: false as const })))
    let worker: Worker
    recodeStats.workers++
    try {
      worker = new Worker(WORKER, { eval: true, workerData: { lib: WAWOFF2, max: MAX_DECODED }, resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 64 } })
    } catch {
      return refuse()
    }
    let done = false
    const finish = (result: Recoded[] | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      void worker.terminate()
      if (result) resolve(result)
      else refuse()
    }
    const timer = setTimeout(() => finish(null), TIME_LIMIT_MS)
    worker.once('message', (out: (Uint8Array | null)[]) => finish(fonts.map((_, i) => (out[i] ? { ok: true as const, bytes: Buffer.from(out[i]!) } : { ok: false as const }))))
    worker.once('error', () => finish(null))
    worker.once('exit', () => finish(null))
    worker.postMessage(fonts.map((f) => new Uint8Array(f)))
  })
}
