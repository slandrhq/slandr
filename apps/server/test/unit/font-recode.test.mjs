// Theme fonts decoded and encoded again before they're kept (0.9.18, part ten; lib/fontRecode.ts): a header that says
// the font decodes past the limit is refused before anything is decoded, and the wait is bounded.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FontsBusy, declaredSize, recodeFonts, recodeStats } from '../../src/lib/fontRecode.ts'

const REPO = new URL('../../../../', import.meta.url).pathname
const good = readFileSync(`${REPO}apps/client/public/fonts/newsreader-latin.woff2`)

test('a font whose header says it decodes past the limit is refused, and nothing is decoded', async () => {
  const huge = Buffer.from(good)
  huge.writeUInt32BE(512 * 1024 * 1024, 16)
  assert.equal(declaredSize(huge), 512 * 1024 * 1024)
  const before = recodeStats.workers
  assert.deepEqual(await recodeFonts([huge]), [{ ok: false }])
  assert.equal(recodeStats.workers, before)
})

test('a WOFF2 header over garbage, and a font cut short, are refused; a real font comes through', async () => {
  const garbage = Buffer.concat([good.subarray(0, 48), Buffer.alloc(good.length - 48, 7)])
  const cut = good.subarray(0, Math.floor(good.length / 2))
  assert.deepEqual((await recodeFonts([good, garbage, cut])).map((r) => r.ok), [true, false, false])
})

test('busy: one upload at a time per account, and at most three waiting', async () => {
  const one = recodeFonts([good], { account: 'a' })
  await assert.rejects(recodeFonts([good], { account: 'a' }), FontsBusy)
  const waiting = [recodeFonts([good], { account: 'b' }), recodeFonts([good], { account: 'c' }), recodeFonts([good], { account: 'd' })]
  await assert.rejects(recodeFonts([good], { account: 'e' }), FontsBusy)
  for (const r of [one, ...waiting]) assert.equal((await r)[0].ok, true)
})
