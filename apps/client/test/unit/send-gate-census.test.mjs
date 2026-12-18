// 0.10.0 E3-4 fix round 5 (R6-S1, Codex's round-6 BLOCKERs 1–2): every path that sends something into a conversation
// goes through the send gate (src/lib/e2ee/sendGate.ts), and a new one can't skip it. The census scans the client's
// source for what sends (a message emitted, a reaction, a forward, a vote or a poll's end, an upload, an edit, alt text, a
// call connected), and each file and pattern it finds must be in ROUTES with how it's routed:
//   gate         the file asks the gate (imports lib/e2ee/sendGate and calls gate, gateNow or useDmSendGate)
//   sealed-only  it sends only what's sealed (the engine refuses without keys)
//   server-only  a server channel's sender (forums, galleries): the gate's rule 1, plain
//   by-design    not a send into a conversation, or the thing a gated caller calls (said why)
// A hit in a file or of a pattern not listed fails until it's classified.
//   node --import tsx --test test/unit/send-gate-census.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))

/** What sends, by name: a pattern, or a test of the whole file (fix round 6, the round-7 reader's planted senders) */
export const PATTERNS = {
  // (fix round 6: and the event's name as a string)
  message: /SocketEvents\.MESSAGE_SEND|['"`]message:send['"`]/,
  reaction: /\/reactions\//,
  forward: /\/forward[`'"]/,
  vote: /\/votes[`'"]/,
  pollEnd: /\/polls\/\$\{[^}]+\}\/end/,
  upload: /\buploadAttachment\b/,
  sealedUpload: /\buploadSealed\b/,
  // (fix round 6: or a file that patches anything and builds a message's path anywhere: a path kept in a variable first)
  // (fix round 7, the round-8 reader's NIT: counted per call, each patch in such a file, so a second edit in a file that
  // already asks the gate fails until it's counted; and a message's path built by joining strings too)
  edit: (text) => (/\/messages\/(\$\{|['"`]\s*\+)/.test(text) ? (text.match(/\bapi\.patch\b/g) ?? []).length : 0),
  altText: /\/attachments\/\$\{[^}]+\}`,\s*\{\s*altText/,
  call: /\.connect\([^)]*\bgrant\b/,
  sealedEvent: /\/sealed[`'"]/,
}

/** Each file that sends, and how each pattern found in it is routed */
export const ROUTES = {
  'stores/messageStore.ts': { message: 'gate', reaction: 'gate', edit: 'gate' },
  'components/chat/Poll.tsx': { message: 'gate', vote: 'gate', pollEnd: 'gate' },
  'components/chat/Forwarded.tsx': { forward: 'gate' },
  'components/chat/UploadTray.tsx': { upload: 'gate', sealedUpload: 'gate' },
  // (0.10.2: Edit's alt text saving moved here from MessageList, whose one patch it was, for a channel's and a
  // conversation's Edit alike)
  'components/chat/EditPictures.tsx': { altText: 'gate' },
  'stores/voiceStore.ts': { call: 'gate' },
  // (who reacted: a GET)
  'components/chat/Reactions.tsx': { reaction: 'by-design' },
  // (the LiveKit connect inside connect(), which makes nothing for a grant without e2ee when its caller's gate said
  // sealed: `mustSeal`, checked below)
  'lib/voiceRoom.ts': { call: 'by-design' },
  // (1.0.0: uploadSealed's own definition, which refuses: nothing is sealed or uploaded by it)
  'lib/e2ee/files.ts': { sealedUpload: 'by-design' },
  // (uploadAttachment's own definition: its callers are counted)
  'lib/uploads.ts': { upload: 'by-design' },
  'components/forum/ForumBody.tsx': { message: 'server-only', edit: 'server-only' },
  'components/forum/GalleryNewPost.tsx': { message: 'server-only' },
}

/**
 * (fix round 6, R7-S2: the census found a sender in a file that asked the gate on another path, UploadTray's release)
 * How many times each gated file sends each way: a second sender in a file that already asks the gate fails until it's
 * looked at and counted here. A sender called through a helper is the helper's: UploadTray's `start` takes the gate's
 * answer (its type), and a gate answer can't be made outside sendGate.ts (below)
 */
export const COUNTS = {
  'stores/messageStore.ts': { message: 1, reaction: 1, edit: 1 },
  'components/chat/Poll.tsx': { message: 1, vote: 1, pollEnd: 1 },
  'components/chat/Forwarded.tsx': { forward: 1 },
  'components/chat/UploadTray.tsx': { upload: 2, sealedUpload: 2 },
  'components/chat/EditPictures.tsx': { altText: 1 },
  'stores/voiceStore.ts': { call: 2 },
}
/** A gate's answer written out by hand: only the gate gives them */
const MADE_ANSWER = /\bgo:\s*['"`](sealed|plain|ask|hold)['"`]/
const has = (re, text) => (typeof re === 'function' ? re(text) : re.test(text))
const countOf = (re, text) => (typeof re === 'function' ? Number(re(text)) : (text.match(new RegExp(re.source, 'g')) ?? []).length)

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}

/** The census over `files` ({ path relative to src, text }): what's found that isn't classified, or is and doesn't hold */
export function census(files) {
  const faults = []
  for (const { path, text } of files) {
    if (path === 'lib/e2ee/sendGate.ts') continue
    if (MADE_ANSWER.test(text)) faults.push(`${path}: a send gate answer is made here (only lib/e2ee/sendGate.ts gives them)`)
    const found = Object.entries(PATTERNS).filter(([, re]) => has(re, text)).map(([name]) => name)
    if (!found.length) continue
    const routes = ROUTES[path]
    for (const name of found) {
      const route = routes?.[name]
      if (!route) { faults.push(`${path}: ${name} isn't routed (add it to ROUTES once it goes through the send gate)`); continue }
      if (route === 'gate' && !(/from ['"][./]*(lib\/e2ee\/|\.\/)sendGate['"]/.test(text) && /\b(gate|gateNow|useDmSendGate)\(/.test(text))) faults.push(`${path}: ${name} is routed 'gate' but the file doesn't ask the send gate`)
      const counted = COUNTS[path]?.[name]
      if (route === 'gate' && countOf(PATTERNS[name], text) !== counted) faults.push(`${path}: ${name} is found ${countOf(PATTERNS[name], text)} times, counted ${counted ?? 0} (a sender added to a gated file: route it through the gate, then count it)`)
    }
  }
  return faults
}

const files = walk(SRC).map((p) => ({ path: relative(SRC, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }))

test('every sender in the client goes through the send gate, or is classified', () => {
  assert.deepEqual(census(files), [])
})

test('every classified file still sends what it was classified for (no stale rows)', () => {
  for (const [path, routes] of Object.entries(ROUTES)) {
    const text = files.find((f) => f.path === path)?.text ?? ''
    for (const name of Object.keys(routes)) assert.ok(has(PATTERNS[name], text), `${path}: ${name} is listed but no longer found`)
  }
})

test('a new file emitting a message without the gate fails the census', () => {
  const planted = [...files, { path: 'components/chat/Planted.tsx', text: "import { getSocket } from '../../lib/socket'\ngetSocket().emit(SocketEvents.MESSAGE_SEND, { channelId, content })\n" }]
  assert.deepEqual(census(planted), ["components/chat/Planted.tsx: message isn't routed (add it to ROUTES once it goes through the send gate)"])
})

test('a gated file that stops asking the gate fails the census', () => {
  const changed = files.map((f) => (f.path === 'components/chat/Forwarded.tsx' ? { ...f, text: f.text.replace(/import \{[^}]*\} from '..\/..\/lib\/e2ee\/sendGate'\n/, '') } : f))
  assert.deepEqual(census(changed), ["components/chat/Forwarded.tsx: forward is routed 'gate' but the file doesn't ask the send gate"])
})

test('a call connects nothing once the gate said sealed (lib/voiceRoom.ts mustSeal; 1.0.0: no grant carries an encrypted call)', () => {
  const text = files.find((f) => f.path === 'lib/voiceRoom.ts').text
  assert.match(text, /if \(options\.mustSeal\) return 'plain-offered'/)
  // (and nothing of LiveKit's frame encryption is set up: no worker, no key provider)
  assert.doesNotMatch(text, /e2ee-worker|keyProvider|setE2EEEnabled/)
})

// (fix round 6, the round-7 reader's census-planted.test.mjs: what it missed, each now caught)
test('a literal event name, an edit through a variable path, a second sender in a gated file and a made answer each fail it', () => {
  const plant = (path, text) => census([...files.filter((f) => f.path !== path), { path, text }])
  assert.deepEqual(plant('components/chat/Planted.tsx', "getSocket().emit('message:send', { channelId, content })"), ["components/chat/Planted.tsx: message isn't routed (add it to ROUTES once it goes through the send gate)"])
  assert.deepEqual(plant('components/chat/Planted.tsx', "const url = `/api/channels/${c}/messages/${id}`\nawait api.patch(url, { content })"), ["components/chat/Planted.tsx: edit isn't routed (add it to ROUTES once it goes through the send gate)"])
  const tray = files.find((f) => f.path === 'components/chat/UploadTray.tsx').text
  assert.deepEqual(plant('components/chat/UploadTray.tsx', `${tray}\nexport const sneak = (c: string, f: File) => uploadAttachment(c, f, () => {})\n`), ['components/chat/UploadTray.tsx: upload is found 3 times, counted 2 (a sender added to a gated file: route it through the gate, then count it)'])
  assert.deepEqual(plant('components/chat/UploadTray.tsx', tray.replace('start(key, file, abort, now)', "start(key, file, abort, { go: 'plain' })")), ['components/chat/UploadTray.tsx: a send gate answer is made here (only lib/e2ee/sendGate.ts gives them)'])
})

// (fix round 7, the round-8 reader's census-planted-r8.test.mjs: edits counted per call, and a path joined from strings)
test('a second edit in a gated file, and an edit whose message path is joined from strings, each fail it', () => {
  const plant = (path, text) => census([...files.filter((f) => f.path !== path), { path, text }])
  const store = files.find((f) => f.path === 'stores/messageStore.ts').text
  assert.deepEqual(plant('stores/messageStore.ts', `${store}\nexport const quickEdit = (c: string, id: string, content: string) => api.patch(\`/api/channels/\${c}/messages/\${id}\`, { content })\n`), ['stores/messageStore.ts: edit is found 2 times, counted 1 (a sender added to a gated file: route it through the gate, then count it)'])
  assert.deepEqual(plant('components/chat/Planted.tsx', "export const ed = (c: string, id: string, content: string) => api.patch('/api/channels/' + c + '/messages/' + id, { content })"), ["components/chat/Planted.tsx: edit isn't routed (add it to ROUTES once it goes through the send gate)"])
})
