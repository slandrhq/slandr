// A limit's Retry-After (lib/rateLimit.ts tooMany) is the time left in its window, rounded up to a whole second: never
// past what's left, never 0 (0.10.0 F9a, S111). Redis's TTL rounds a key's last part-second down to 0, which was read as
// "no time on it" and answered the whole window: a 429 sent in a window's last second said Retry-After 60.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tooMany, waitSentence } from '../../src/lib/rateLimit.ts'

/** Redis as far as tooMany reads it: a key with `ms` left (-2 gone, -1 no time on it), by either of its two clocks. */
const redisWith = (ms) => ({
  pttl: async () => ms,
  ttl: async () => (ms < 0 ? ms : Math.floor(ms / 1000)),
})
/** The reply's Retry-After, as tooMany sends it. */
async function retryAfter(ms) {
  const headers = {}
  const reply = {
    request: { t: (words) => words },
    status() { return this },
    header(name, value) { headers[name] = value; return this },
    send() { return this },
  }
  await tooMany({ redis: redisWith(ms) }, reply, 'search', 'user:x')
  return Number(headers['Retry-After'])
}

test('in a window\'s last second: 1, not the whole window', async () => {
  assert.equal(await retryAfter(300), 1)
  assert.equal(await retryAfter(999), 1)
})

test('rounded up to the next whole second, so a retry after it passes', async () => {
  assert.equal(await retryAfter(1000), 1)
  assert.equal(await retryAfter(1001), 2)
  assert.equal(await retryAfter(59_001), 60)
})

test('a key already gone: 1; a key with no time on it: the limit\'s window', async () => {
  assert.equal(await retryAfter(-2), 1)
  assert.equal(await retryAfter(-1), 60)
})

test('100 edges: never more than a second over the time left, never under it', async () => {
  const off = []
  for (let i = 0; i < 100; i++) {
    const ms = 1 + Math.floor(Math.random() * 60_000)
    const said = await retryAfter(ms)
    if (said * 1000 < ms || said * 1000 - ms >= 1000 || said < 1) off.push(`${ms} ms left: Retry-After ${said}`)
  }
  assert.deepEqual(off, [])
})

// The wait's sentence (the seams batch): a webhook posting too fast and too many guesses at a backup's key say it from the
// same seconds as their Retry-After, as every other limit does. (t: English, interpolating, with i18next's one-form)
const t = (words, o = {}) => (o.count === 1 && o.defaultValue_one ? o.defaultValue_one : words).replace(/{{(\w+)}}/g, (_, k) => String(o[k]))
test('a refusal\'s wait in words: under a minute a moment, else the minutes rounded up', () => {
  assert.equal(waitSentence(1, t), 'Wait a moment and try again.')
  assert.equal(waitSentence(59, t), 'Wait a moment and try again.')
  assert.equal(waitSentence(60, t), 'Try again in 1 minute.')
  assert.equal(waitSentence(400, t), 'Try again in 7 minutes.')
})
