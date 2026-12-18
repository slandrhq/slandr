// Who hears each live event (0.10.0, K3 A6): every socket emit in apps/server/src, read from the source, with its
// audience told by the room it's sent to: a channel's room (channelRoom, `channel:${…}`), channelAudience (the whole
// server only while nobody's View channel is denied there, else the people who see it), the rooms of named people
// (userRoom), a server's room (serverRoom: every member, whatever channels they see), an instance room (the Admins',
// the Creator's…), every connection (io.emit with no room), or the connection itself. Those that reach a server's room
// or everyone, and any whose room the reading can't tell, are listed in test/socket-audiences.json, each with why it
// carries nothing a member who can't see a channel shouldn't have; a new one fails here, naming it, as a new route
// without a sign-in guard fails test/unit/route-guards.test.mjs. The live half is
// test/integration/socket-leakage.test.mjs (what a denied member's socket really hears). No server here: CI's test:unit.
// What a reading can't see: a payload built elsewhere (the list says what each carries, a reader checks it), a room
// held in a variable named like another (`rooms`, listed as unresolved), and an emit through a helper of a file's own
// (its emit is read where the helper is written, once).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '../../src')
const LIST = path.join(here, '../socket-audiences.json')
const filesUnder = (dir) => readdirSync(dir).flatMap((f) => {
  const full = path.join(dir, f)
  return statSync(full).isDirectory() ? filesUnder(full) : /\.ts$/.test(f) ? [full] : []
})

/** From an index just past a `(`, the index of its closing `)` (strings and template literals skipped). */
function closing(text, from) {
  let depth = 1
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return -1
}

/**
 * Back from an index, the chain an `.emit(` hangs on: `fastify.io.to(serverRoom(id)).except(rooms)`, across lines too
 * (`fastify.io\n  .to(…)\n  .emit(`: whitespace before a `.` belongs to the chain).
 */
function chainBefore(text, at) {
  let i = at - 1
  for (;;) {
    if (i < 0) break
    const c = text[i]
    if (/\s/.test(c)) {
      let j = i
      while (j >= 0 && /\s/.test(text[j])) j--
      if (text[i + 1] === '.' && j >= 0 && /[\w$)?!]/.test(text[j])) { i = j; continue }
      break
    }
    if (c === ')') {
      let depth = 1
      for (i--; i >= 0 && depth; i--) { if (text[i] === ')') depth++; else if (text[i] === '(') depth-- }
      continue
    }
    if (/[\w.$?!]/.test(c)) { i--; continue }
    break
  }
  return text.slice(i + 1, at).replace(/\s+/g, '')
}

/** The arguments of each `.to(…)`, `.in(…)` and `.except(…)` in a chain. */
function roomsOf(chain) {
  const out = { to: [], except: [] }
  for (const m of chain.matchAll(/\.(to|in|except)\(/g)) {
    const start = m.index + m[0].length
    const end = closing(chain, start)
    out[m[1] === 'except' ? 'except' : 'to'].push(chain.slice(start, end))
  }
  return out
}

/** Who a room (the text of a `to()`/`in()` argument, or a whole expression) reaches, widest first. */
function roomAudience(room) {
  if (/channelAudience\(/.test(room)) return 'channelAudience'
  if (/serverRoom\b|`server:\$\{/.test(room)) return 'server'
  if (/channelRoom\b|`channel:\$\{/.test(room)) return 'channel'
  if (/userRoom\b|`user:\$\{/.test(room)) return 'user'
  if (/^[A-Z_]+_ROOM$/.test(room.trim()) || /^roomOf\(/.test(room.trim())) return 'instance'
  return 'unresolved'
}

/** Who a chain reaches: its rooms, or everyone (io with no room, a socket's `.broadcast`), or the socket itself. */
function audienceOf(chain) {
  const { to } = roomsOf(chain)
  const plain = chain.replace(/\?/g, '')
  const receiver = plain.split(/[.(]/)[0]
  if (!to.length) {
    if (/(^|\.)io(\.local)?$/.test(plain) || /\.broadcast$/.test(plain)) return 'everyone'
    if (['socket', 's'].includes(receiver)) return 'self'
    return 'unresolved'
  }
  return roomAudience(to.join(' '))
}

/**
 * The room a socket in a `fetchSockets()` loop came from: `for (const s of await X.fetchSockets())`, or of a name bound to
 * `await X.fetchSockets()`. Read back from the emit; null when the socket isn't a loop's.
 */
function loopRoom(text, at, name) {
  const before = text.slice(Math.max(0, at - 3000), at)
  const loops = [...before.matchAll(new RegExp(`for \\(const ${name} of (await )?([^\\n]*?)\\)(?:\\s|\\{)`, 'g'))]
  const loop = loops.at(-1)
  if (!loop) return null
  let source = loop[2]
  if (!/fetchSockets\(\)/.test(source)) {
    const bound = [...before.matchAll(new RegExp(`(?:const|let) ${source.trim()} = await ([^\\n]*?)\\.fetchSockets\\(\\)`, 'g'))].at(-1)
    if (!bound) return null
    source = bound[1]
  } else source = source.replace(/\.(local\.)?fetchSockets\(\).*$/, '')
  // (a ternary over io itself, `(userId ? io.in(…) : io)`, reaches everyone)
  if (/[?:]\s*(fastify\.)?io\s*\)?\s*$/.test(source) || /^(fastify\.)?io$/.test(source.trim())) return 'everyone'
  return roomAudience(source)
}

/**
 * Slandr's own EventEmitters, by the file that emits on each (fix 2: by file, so a socket alias named like one elsewhere
 * isn't skipped): their `.emit(` is no socket's. Any other receiver must be a socket, `io`, or an alias of `io`.
 * (`io.serverSideEmit(` isn't read: it goes to the other server nodes, never to a client.)
 */
const EMITTERS = {
  authEvents: ['lib/auth.ts', 'lib/accountDeletion.ts', 'routes/passwordResets/index.ts', 'routes/instanceAdmin/index.ts', 'routes/bots/index.ts', 'routes/auth/index.ts'],
  memberEvents: ['lib/auth.ts'],
  discordRoleEvents: ['lib/discordRoles.ts'],
}

/** Every socket emit in one file's text: its event, its audience, its line. */
function emitsIn(file, text) {
  const found = []
  for (const m of text.matchAll(/\.emit\(/g)) {
    const chain = chainBefore(text, m.index)
    const plain = chain.replace(/\?/g, '')
    const receiver = plain.split(/[.(]/)[0]
    const argsStart = m.index + m[0].length
    const event = text.slice(argsStart, closing(text, argsStart)).split(',')[0].trim()
    const at = { file, event, line: text.slice(0, m.index).split('\n').length, chain }
    if (/(^|\.)io(\.|$)/.test(plain)) { found.push({ ...at, audience: audienceOf(chain) }); continue }
    if (/^(socket|s)(\.|$)/.test(plain)) {
      // a socket's own (self), its broadcast (everyone), or one of a fetchSockets() loop (that loop's room)
      const viaLoop = /^(socket|s)$/.test(plain) ? loopRoom(text, m.index, receiver) : null
      found.push({ ...at, audience: viaLoop ?? audienceOf(chain), ...(viaLoop && { loop: true }) })
      continue
    }
    // an alias of io (`const everyone = fastify.io.to(…)`, `const bus = fastify.io`) first, whatever it's named; then one
    // of Slandr's EventEmitters in a file that emits on it; else a receiver this reading can't tell
    const alias = [...text.slice(0, m.index).matchAll(new RegExp(`(?:const|let) ${receiver} = ([^;\\n]*)`, 'g'))].at(-1)?.[1]
    if (alias && /(^|\.)io(\.|\b|$)/.test(alias.trim())) { found.push({ ...at, audience: audienceOf(chainBefore(`${alias.trim()}.emit(`, alias.trim().length)), alias: true }); continue }
    if (EMITTERS[receiver]?.includes(file)) continue
    found.push({ ...at, audience: 'unresolved', alias: true })
  }
  return found
}

const WIDE = new Set(['server', 'everyone', 'unresolved'])
const keyOf = (e) => `${e.file} ${e.event} → ${e.audience}`
/** The wide emits grouped by file, event and audience, with how many sites each. */
function grouped(emits) {
  const by = new Map()
  for (const e of emits.filter((x) => WIDE.has(x.audience))) {
    const k = keyOf(e)
    by.set(k, { file: e.file, event: e.event, audience: e.audience, sites: (by.get(k)?.sites ?? 0) + 1, lines: [...(by.get(k)?.lines ?? []), e.line] })
  }
  return by
}

const all = filesUnder(SRC).flatMap((full) => emitsIn(path.relative(SRC, full).split(path.sep).join('/'), readFileSync(full, 'utf8')))
const list = JSON.parse(readFileSync(LIST, 'utf8')).emits

test('every socket emit is read, and each reaching a server\'s room or everyone is listed with why', () => {
  const counts = {}
  for (const e of all) counts[e.audience] = (counts[e.audience] ?? 0) + 1
  console.log(`# ${all.length} socket emits in ${new Set(all.map((e) => e.file)).size} files: ${JSON.stringify(counts)}`)
  assert.ok(all.length > 150, `${all.length} emits read`)
  const have = grouped(all)
  const listed = new Map(list.map((e) => [keyOf(e), e]))
  const unlisted = [...have.values()].filter((e) => !listed.has(keyOf(e))).map((e) => `${keyOf(e)} (line ${e.lines.join(', ')})`)
  assert.deepEqual(unlisted, [],
    'an event sent to a server\'s room (every member, whatever channels they see), to every connection, or to a room this reading can\'t tell: send it to channelAudience or the channel\'s room if it carries anything of a channel, or list it in test/socket-audiences.json with why it carries nothing a member who can\'t see a channel shouldn\'t have')
  const moved = [...have.values()].filter((e) => listed.has(keyOf(e)) && listed.get(keyOf(e)).sites !== e.sites).map((e) => `${keyOf(e)}: ${listed.get(keyOf(e)).sites} listed, ${e.sites} in the source`)
  assert.deepEqual(moved, [], 'a listed event is sent from more or fewer places than the list says: read the new one, then the count')
  const gone = list.filter((e) => !have.has(keyOf(e))).map(keyOf)
  assert.deepEqual(gone, [], 'listed events no longer sent that way: take them off the list')
  for (const e of list) assert.ok(typeof e.why === 'string' && e.why.length > 20, `${keyOf(e)} says why`)
})

test('the reading tells each audience apart, and a made-up server-room emit of a channel\'s activity is caught', () => {
  const sample = [
    "fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNEL_ACTIVITY, { serverId, channelId })",
    "io.to(await channelAudience(fastify, access.channel)).emit(SocketEvents.CHANNEL_ACTIVITY, { channelId })",
    "fastify.io.to(`channel:${channelId}`).emit(SocketEvents.MESSAGE_NEW, message)",
    "fastify.io.to(channelRoom(channelId)).emit(SocketEvents.MESSAGE_PINNED, pin)",
    "if (others.length) fastify.io.to(others.map(userRoom)).emit(SocketEvents.THREAD_ACTIVITY, { parentId })",
    "fastify.io.to(rows.map((r) => userRoom(r.id))).emit(SocketEvents.FRIEND_CALL, x)",
    "fastify.io.local.to(CREATOR_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})",
    "fastify.io.emit(SocketEvents.THEMES_CHANGED, {})",
    "socket.emit(SocketEvents.SOCKET_READY)",
    "socket.to(room).emit(SocketEvents.TYPING_UPDATE, { channelId })",
    "fastify.io.to(serverRoom(serverId)).except(rooms).emit(SocketEvents.SERVER_SAFETY, { serverId })",
    "authEvents.emit('sessionsChanged', { userId })",
    "fastify.io?.to(STORAGE_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})",
  ].join('\n')
  assert.deepEqual(emitsIn('x.ts', sample).map((e) => `${e.event} ${e.audience}`), [
    'SocketEvents.CHANNEL_ACTIVITY server', 'SocketEvents.CHANNEL_ACTIVITY channelAudience', 'SocketEvents.MESSAGE_NEW channel',
    'SocketEvents.MESSAGE_PINNED channel', 'SocketEvents.THREAD_ACTIVITY user', 'SocketEvents.FRIEND_CALL user', 'SocketEvents.INSTANCE_HEALTH instance',
    'SocketEvents.THEMES_CHANGED everyone', 'SocketEvents.SOCKET_READY self', 'SocketEvents.TYPING_UPDATE unresolved', 'SocketEvents.SERVER_SAFETY server',
    // (fix 2: authEvents emits in lib/auth.ts and five other files; in x.ts it's a receiver nothing says is an emitter)
    "'sessionsChanged' unresolved", 'SocketEvents.INSTANCE_HEALTH instance',
  ])
  // (fix 1) the reader's four: a chain across lines, a fetchSockets() loop, a socket's broadcast, an alias of io.to()
  const plants = [
    "export function x(fastify: any, id: string) { fastify.io\n  .to(serverRoom(id))\n  .emit(SocketEvents.CHANNEL_ACTIVITY, { id }) }",
    "export async function x(fastify: any, id: string) { for (const s of await fastify.io.in(serverRoom(id)).fetchSockets()) s.emit(SocketEvents.CHANNEL_ACTIVITY, { id }) }",
    "export function x(socket: any, id: string) { socket.broadcast.emit(SocketEvents.CHANNEL_ACTIVITY, { id }) }",
    "export function x(fastify: any, id: string) { const everyone = fastify.io.to(serverRoom(id)); everyone.emit(SocketEvents.CHANNEL_ACTIVITY, { id }) }",
  ]
  assert.deepEqual(plants.map((t) => emitsIn('lib/posting.ts', t).map((e) => e.audience)), [['server'], ['server'], ['everyone'], ['server']])
  assert.deepEqual(emitsIn('lib/x.ts', "const sockets = await fastify.io.in(serverRoom(id)).fetchSockets()\nfor (const socket of sockets) {\n  socket.emit(SocketEvents.X, {})\n}").map((e) => e.audience), ['server'])
  assert.deepEqual(emitsIn('lib/x.ts', "const thing = makeThing(); thing.emit('x')").map((e) => e.audience), ['unresolved'])
  assert.deepEqual(emitsIn('lib/auth.ts', "authEvents.emit('sessionsChanged', { userId })"), [])
  // (fix 2) an alias of io named like an emitter, and an emitter's name in a file that has no such emitter
  assert.deepEqual(emitsIn('lib/posting.ts', "const events = fastify.io.to(serverRoom(id))\nevents.emit(SocketEvents.X, {})").map((e) => e.audience), ['server'])
  assert.deepEqual(emitsIn('lib/posting.ts', "const bus = fastify.io\nbus.emit(SocketEvents.X, {})").map((e) => e.audience), ['everyone'])
  assert.deepEqual(emitsIn('lib/posting.ts', "authEvents.emit('x', {})").map((e) => e.audience), ['unresolved'])
  // lib/posting.ts' channel activity sent to the server's room instead (the leak this catches): not on the list
  const attack = emitsIn('lib/posting.ts', "io.to(serverRoom(access.channel.serverId)).emit(SocketEvents.CHANNEL_ACTIVITY, { channelId })")
  const listed = new Set(list.map(keyOf))
  assert.deepEqual(attack.filter((e) => WIDE.has(e.audience) && !listed.has(keyOf(e))).map(keyOf), ['lib/posting.ts SocketEvents.CHANNEL_ACTIVITY → server'])
})
