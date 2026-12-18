// The marker (0.10.0 P1, src/marker.js): what an instance's client build says of itself at /client.json. Only the
// boolean true counts as plugins, and only from a client of 0.10.0 or later; any other shape, a page in its place, a
// redirect or a file too big reads as no plugins; no answer, or a 5xx, leaves what was read before (null).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MARKER_BYTES, NONE, hasOwnPages, parseMarker, readMarker, sameMarker } from '../src/marker.js'

test('the file a build writes, and every lie about it', () => {
  assert.deepEqual(parseMarker('{"version":"0.10.0","plugins":true}\n'), { version: '0.10.0', plugins: true })
  assert.deepEqual(parseMarker('{"version":"0.10.0","plugins":false}'), { version: '0.10.0', plugins: false })
  for (const plugins of ['"true"', '1', '["insights"]', '{"insights":true}', 'null', '"yes"']) {
    assert.equal(parseMarker(`{"version":"0.10.0","plugins":${plugins}}`).plugins, false, plugins)
  }
  for (const text of ['<!doctype html><title>Slandr</title>', '', 'true', '[true]', '"plugins"', 'null', '{"plugins":true', '\u0000']) {
    assert.deepEqual(parseMarker(text), { ...NONE }, JSON.stringify(text))
  }
  for (const version of ['0.10', 'v0.10.0', '0.10.0 ', '1.2.3.4', 'x'.repeat(80), '0.10.0-' + 'a'.repeat(60), 10]) {
    assert.equal(parseMarker(JSON.stringify({ version, plugins: true })).version, null, String(version))
  }
  assert.equal(parseMarker('{"version":"0.10.0-rc.1","plugins":true}').version, '0.10.0-rc.1')
})

test('pages of its own: plugins true from a client of 0.10.0 or later, and nothing else', () => {
  assert.equal(hasOwnPages({ version: '0.10.0', plugins: true }), true)
  assert.equal(hasOwnPages({ version: '1.4.2', plugins: true }), true)
  for (const client of [undefined, null, {}, 'yes', { plugins: true }, { version: '0.10.0' }, { version: '0.10.0', plugins: 'true' },
    { version: '0.10.0', plugins: false }, { version: '0.9.21', plugins: true }, { version: '0.9.99', plugins: true }, { version: 'v1.0.0', plugins: true }, { version: '0.10', plugins: true }]) {
    assert.equal(hasOwnPages(client), false, JSON.stringify(client))
  }
  assert.equal(sameMarker({ version: '0.10.0', plugins: true }, { version: '0.10.0', plugins: true }), true)
  assert.equal(sameMarker(undefined, { version: '0.10.0', plugins: true }), false)
  assert.equal(sameMarker({ version: '0.10.0', plugins: false }, { version: '0.10.0', plugins: true }), false)
})

const answer = (status, body, headers = {}) => async () => new Response(body, { status, headers })

test('reading it: no redirect, no cookie, no cache; what each answer means', async () => {
  let asked
  const seen = async (url, init) => { asked = { url, init }; return new Response('{"version":"0.10.0","plugins":true}', { status: 200 }) }
  assert.deepEqual(await readMarker(seen, 'https://kestrel.lan'), { version: '0.10.0', plugins: true })
  assert.equal(asked.url, 'https://kestrel.lan/client.json')
  assert.deepEqual([asked.init.redirect, asked.init.credentials, asked.init.cache, asked.init.method], ['error', 'omit', 'no-store', 'GET'])
  assert.ok(asked.init.signal instanceof AbortSignal)
  // An instance from before 0.10.0: its app's page in the file's place (nginx), or a 404
  assert.deepEqual(await readMarker(answer(200, '<!doctype html><div id="root"></div>', { 'content-type': 'text/html' }), 'https://old.lan'), { ...NONE })
  assert.deepEqual(await readMarker(answer(404, 'Not found'), 'https://old.lan'), { ...NONE })
  assert.deepEqual(await readMarker(answer(403, '{"version":"0.10.0","plugins":true}'), 'https://x.lan'), { ...NONE })
  // Restarting (nginx's 502/503), or not answering at all: unknown, so what was read before stands
  for (const status of [500, 502, 503, 504]) assert.equal(await readMarker(answer(status, '{"version":"0.10.0","plugins":true}'), 'https://x.lan'), null, String(status))
  assert.equal(await readMarker(async () => { throw new TypeError('fetch failed') }, 'https://x.lan'), null)
  // A redirect isn't followed (redirect: 'error' makes the fetch fail): unknown
  assert.equal(await readMarker(async (_u, init) => { if (init.redirect === 'error') throw new TypeError('redirect'); return new Response('{"version":"0.10.0","plugins":true}') }, 'https://x.lan'), null)
  // Too big: no plugins, and the read stops
  const big = `{"version":"0.10.0","plugins":true,"pad":"${'x'.repeat(MARKER_BYTES)}"}`
  assert.deepEqual(await readMarker(answer(200, big), 'https://x.lan'), { ...NONE })
  let pulled = 0
  const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024).fill(32)) } })
  assert.deepEqual(await readMarker(async () => new Response(endless), 'https://x.lan'), { ...NONE })
  assert.ok(pulled < 10, `read ${pulled} KB of an endless answer`)
  // Just under the size, still read
  const fits = JSON.stringify({ version: '0.10.0', plugins: true, pad: 'x'.repeat(MARKER_BYTES - 60) })
  assert.deepEqual(await readMarker(answer(200, fits), 'https://x.lan'), { version: '0.10.0', plugins: true })
})
