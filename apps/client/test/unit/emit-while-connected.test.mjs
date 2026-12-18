// What's stale once it's old (typing, Away's idle and active) is sent only while connected (0.10.2): socket.io-client
// keeps every emit made while it's down and sends them all at once on its return, and ten minutes of typing on a train
// was 200 typing signals in one burst ahead of the message (the server now reads a connection at 200 packets a second).
//   node --import tsx --test test/unit/emit-while-connected.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { emitWhileConnected } from '../../src/lib/socket.ts'

const fake = (connected) => ({ connected, sent: [], emit(...args) { this.sent.push(args) } })

test('sent while connected, with what it carries', () => {
  const s = fake(true)
  emitWhileConnected(s, 'typing:start', { channelId: 'c' })
  assert.deepEqual(s.sent, [['typing:start', { channelId: 'c' }]])
})

test('nothing while the connection is down, so nothing is kept for the return', () => {
  const s = fake(false)
  for (let i = 0; i < 250; i++) emitWhileConnected(s, 'typing:start', { channelId: 'c' })
  emitWhileConnected(s, 'presence:idle')
  assert.deepEqual(s.sent, [])
})

test("the Composer's typing and Away's idle and active go through it", () => {
  const composer = readFileSync(new URL('../../src/components/chat/Composer.tsx', import.meta.url), 'utf8')
  const idle = readFileSync(new URL('../../src/lib/idle.ts', import.meta.url), 'utf8')
  assert.match(composer, /emitWhileConnected\(getSocket\(\), SocketEvents\.TYPING_START/)
  assert.match(composer, /emitWhileConnected\(getSocket\(\), SocketEvents\.TYPING_STOP/)
  assert.doesNotMatch(composer, /getSocket\(\)\.emit\(SocketEvents\.TYPING/)
  assert.match(idle, /emitWhileConnected\(socket, SocketEvents\.PRESENCE_IDLE\)/)
  assert.match(idle, /emitWhileConnected\(socket, SocketEvents\.PRESENCE_ACTIVE\)/)
})
