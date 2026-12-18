// get.slandr.dev's answers (sites/get/answer.mjs), in Node with the repository's deploy/get.sh.
//   node --test sites/get/answer.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { answer } from './answer.mjs'

const script = readFileSync(new URL('../../deploy/get.sh', import.meta.url))
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const ask = (path, method = 'GET', base = 'https://get.slandr.dev') => answer(new Request(new URL(path, base), { method }), script)

test('/ is deploy/get.sh, byte for byte, as plain text', async () => {
  for (const path of ['/', '/?x=1', '']) {
    const res = await ask(path)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('cache-control'), 'public, max-age=300')
    assert.equal(sha(Buffer.from(await res.arrayBuffer())), sha(script))
  }
  // As wrangler hands it over: an ArrayBuffer (a Data module), not a Buffer
  const ab = script.buffer.slice(script.byteOffset, script.byteOffset + script.byteLength)
  const res = answer(new Request('https://get.slandr.dev/'), ab)
  assert.equal(sha(Buffer.from(await res.arrayBuffer())), sha(script))
})

test('HEAD / answers the same headers and no body', async () => {
  const res = await ask('/', 'HEAD')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal((await res.arrayBuffer()).byteLength, 0)
})

test('every other path is a 404 that says where the installer and its guide are', async () => {
  for (const path of ['/get.sh', '/index.html', '/install', '/x/y', '/a//b', '/%2f']) {
    const res = await ask(path)
    assert.equal(res.status, 404, path)
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
    const text = await res.text()
    assert.match(text, /https:\/\/get\.slandr\.dev itself/)
    assert.match(text, /https:\/\/docs\.slandr\.dev\/self-hosting\/quick-path/)
    assert.ok(!text.includes('#!/usr/bin/env bash'))
  }
})

test('plain http is sent to https, so curl -L never runs a script that came in the clear', async () => {
  for (const [path, to] of [['/', 'https://get.slandr.dev/'], ['/?a=b', 'https://get.slandr.dev/?a=b'], ['/nope', 'https://get.slandr.dev/nope']]) {
    const res = await ask(path, 'GET', 'http://get.slandr.dev')
    assert.equal(res.status, 301)
    assert.equal(res.headers.get('location'), to)
    assert.equal((await res.arrayBuffer()).byteLength, 0)
  }
})

test('another method is a 405 naming GET and HEAD', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
    const res = await ask('/', method)
    assert.equal(res.status, 405, method)
    assert.equal(res.headers.get('allow'), 'GET, HEAD')
    assert.ok(!(await res.text()).includes('#!/usr/bin/env bash'))
  }
})
