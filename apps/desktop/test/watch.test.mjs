// The connection addresses for requests to other hosts (0.10.0 DA, fix round 3): a record per request in flight, not
// one per URL, so two requests for one URL at once are both checked, and one that hears nothing fails closed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addressWatch, mayAnswer } from '../src/watch.js'
import { isLocalAddress } from '../src/addresses.js'

test('four requests for one URL at once: a local connection for any refuses them all', () => {
  const a = addressWatch()
  const ws = [1, 2, 3, 4].map(() => a.watch('http://rebind.test:3292/secret'))
  // Only two connections reported (Chromium shares them), one public and one local
  a.saw('http://rebind.test:3292/secret', '93.184.216.34')
  a.saw('http://rebind.test:3292/secret', '127.0.0.6')
  for (const w of ws) assert.equal(mayAnswer(w, isLocalAddress), false)
  for (const w of ws) w.stop()
  assert.equal(a.size, 0)
})

test('a request that hears no address is refused; one that hears only public ones is answered', async () => {
  const a = addressWatch()
  const silent = a.watch('http://x.example/')
  assert.equal(mayAnswer(silent, isLocalAddress), false)
  const ok = a.watch('http://y.example/')
  a.saw('http://y.example/', '93.184.216.34')
  await ok.heard
  assert.equal(mayAnswer(ok, isLocalAddress), true)
  // Another URL's address doesn't count, and a request started after it doesn't hear it
  a.saw('http://x.example/other', '93.184.216.34')
  assert.equal(mayAnswer(silent, isLocalAddress), false)
  const late = a.watch('http://y.example/')
  assert.equal(mayAnswer(late, isLocalAddress), false)
})

test('the round-2 record (one per URL, taken by the first) left the second of two parallel requests unchecked', () => {
  // As fix round 2 kept it: a Map from URL to the last address, read and deleted by each request
  const byUrl = new Map()
  byUrl.set('u', '127.0.0.6')
  const first = byUrl.get('u'); byUrl.delete('u')
  const second = byUrl.get('u') ?? null
  assert.equal(first, '127.0.0.6')
  assert.equal(second, null, 'the second had nothing to check, and passed')
  // The per-request record: both hear it
  const a = addressWatch()
  const [x, y] = [a.watch('u'), a.watch('u')]
  a.saw('u', '127.0.0.6')
  assert.deepEqual([mayAnswer(x, isLocalAddress), mayAnswer(y, isLocalAddress)], [false, false])
})
