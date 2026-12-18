// The audit log's words (0.9.20): every action the server can write to the audit log has a phrase on Instance admin →
// Audit log (pages/admin/auditWords.ts), never the fallback "made a change (…)" that a release-behind app shows. The
// actions are read from the server's own source: every quoted dotted name in any `action:` expression (literals,
// ternaries, fallbacks: audit(), auditServer(), auditMany(), a badge scope's scope.audit()), and the expressions built
// from a template or a constant, which TEMPLATES expands (a new one fails until it's added there).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, whoOf, whereOf } from '../../src/pages/admin/auditWords.ts'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverSrc = path.join(repo, 'apps/server/src')

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(p) ? [p] : []
  })
}

// The templates the server builds an action from, each with the actions it can make
const voiceSchema = readFileSync(path.join(repo, 'packages/shared/src/schemas/voice.ts'), 'utf8')
const voiceActions = JSON.parse(voiceSchema.match(/action: z\.enum\((\[[^\]]*'disconnect'[^\]]*\])\)/)[1].replace(/'/g, '"'))
const cleanup = readFileSync(path.join(serverSrc, 'lib/storageCleanup.ts'), 'utf8').match(/export const CLEANUP_ACTION = '([^']+)'/)[1]
const TEMPLATES = {
  '`voice.${input.action}`': voiceActions.map((a) => `voice.${a}`),
  "`${kind === 'gifs' ? 'gif' : kind === 'sounds' ? 'sound' : 'emoji'}.add-zip`": ['gif.add-zip', 'sound.add-zip', 'emoji.add-zip'],
  CLEANUP_ACTION: [cleanup],
}
// Expressions that pass an action through rather than name one (a type, a schema column, a row's own action), and the
// filters' own `action` (refuse/hold/…), which isn't an audit entry
const PASSED_THROUGH = /^(string|f\.action|auditLog\.action|entry\.action|e\.action|r\.action|row\.action|rules\.action|input\.action|FilterAction|text\(|\{)/

function serverActions() {
  const found = new Set()
  const unknown = []
  for (const file of files(serverSrc)) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/\baction: ([^,}\n]*)/g)) {
      const expr = m[1].trim()
      const named = [...expr.matchAll(/'([a-z][a-z_-]*(?:\.[a-z_-]+)+)'/g)].map((x) => x[1])
      if (named.length) { named.forEach((a) => found.add(a)); continue }
      // (the expression is read up to its first `}` or `,`: a template is matched by the start it shows)
      const template = Object.keys(TEMPLATES).find((t) => t === expr || (expr.length > 8 && t.startsWith(expr)))
      if (template) { TEMPLATES[template].forEach((a) => found.add(a)); continue }
      // Quoted words with no dot ('disconnect', 'hold' as const, a type's 'ask' | 'on'): another object's action, not an audit entry
      if (!PASSED_THROUGH.test(expr) && !/^'[a-z-]+'/.test(expr)) unknown.push(`${path.relative(repo, file)}: ${expr}`)
    }
  }
  return { found, unknownTemplates: unknown }
}

const entry = (action, details = {}, more = {}) => ({
  id: '1', createdAt: new Date().toISOString(), category: 'servers', action, details,
  actor: { id: 'a', name: 'Eric', image: null }, actorName: 'Eric', target: { id: 't', name: 'Ana' }, server: { id: 's', name: 'Workshop' }, ...more,
})

test('the server writes audit entries, and the scan finds them', () => {
  const { found, unknownTemplates } = serverActions()
  assert.ok(found.size > 200, `only ${found.size} actions found: the scan has gone wrong`)
  for (const a of ['member.ban', 'hosting.grant', 'voice.mute', 'gif.add-zip', 'lock.set', 'server.owner-title', 'badge.make', 'badge.limit',
    'storage.cleanup', 'member.nickname', 'member.profile.clear', 'role.unpickable', 'host.domain.failed', 'sign-in.provider-changed']) assert.ok(found.has(a), a)
  assert.deepEqual(unknownTemplates, [], 'an action built from an expression this test doesn’t know: add it to TEMPLATES')
})

test('every action the server can write has words of its own', () => {
  const { found } = serverActions()
  const missing = [...found].filter((action) => {
    const words = describe(entry(action))
    return !words || words.startsWith('made a change (')
  })
  assert.deepEqual(missing, [])
})

test('an action the app doesn’t know says so plainly, with its name', () => {
  assert.equal(describe(entry('newer.thing')), 'made a change (newer.thing)')
})

test('the actions that had no words (0.9.20)', () => {
  assert.equal(describe(entry('channel.talk-limit', { channel: 'Lounge', talking: 4 })), 'let 4 people talk at once in Lounge')
  assert.equal(describe(entry('channel.talk-limit', { channel: 'Lounge', talking: null })), 'turned off the limit on people talking at once in Lounge')
  assert.equal(describe(entry('gif.add', { alt: 'a cat waving' })), 'added the GIF “a cat waving”')
  assert.equal(describe(entry('gif.remove', { alt: '' })), 'removed a GIF')
  assert.equal(describe(entry('host.update.requested', { from: '0.9.19', to: '0.9.20' })), 'asked to update Slandr from 0.9.19 to 0.9.20')
  assert.equal(describe(entry('host.update.finished', { from: '0.9.19', to: '0.9.20', outcome: 'updated' })), 'updated Slandr from 0.9.19 to 0.9.20')
  assert.equal(describe(entry('host.update.finished', { from: '0.9.19', to: '0.9.20', outcome: 'rolled-back' })), 'tried to update Slandr from 0.9.19 to 0.9.20; it went back to 0.9.19 by itself')
  assert.equal(describe(entry('instance.lock', { key: 'name', server: 'Workshop', reason: 'spam' })), 'locked a setting of “Workshop”: Name, saying “spam”')
  assert.equal(describe(entry('instance.lock', { key: 'video', server: null, reason: null })), 'locked a setting of every server: Voice and video')
  assert.equal(describe(entry('instance.unlock', { key: 'files', server: 'Workshop' })), 'unlocked a setting of “Workshop”: Files and links')
  assert.equal(describe(entry('lock.set', { key: 'theme', reason: null })), 'locked a setting as an instance Admin: Theme')
  assert.equal(describe(entry('lock.clear', { key: 'icon' })), 'unlocked a setting as an instance Admin: Icon')
  assert.equal(describe(entry('instance.server-call-limits', { server: 'Workshop', people: 8 })), 'changed the call limits of “Workshop”')
  assert.equal(describe(entry('instance.server-theme.remove', { server: 'Workshop', name: 'Neon', reason: 'unreadable' })), 'removed the theme Neon that “Workshop” uploaded, saying “unreadable”')
  assert.equal(describe(entry('server.theme.removed', { server: 'Workshop', name: 'Neon', reason: null })), 'removed the server’s theme Neon as an instance Admin')
  assert.equal(describe(entry('instance.theme.server-uploads', { on: true })), 'let servers upload themes of their own')
  assert.equal(describe(entry('invite.vanity', { slug: 'workshop', was: 'shop' })), 'set the server’s link that never expires to “workshop” (it was “shop”)')
  assert.equal(describe(entry('invite.vanity.remove', { slug: 'workshop' })), 'removed the server’s link that never expires (“workshop”)')
  assert.equal(describe(entry('outgoing_webhook.create', { name: 'CI' })), 'made the outgoing webhook “CI”')
  assert.equal(describe(entry('outgoing_webhook.update', { name: 'CI', enabled: false })), 'turned off the outgoing webhook “CI”')
  assert.equal(describe(entry('outgoing_webhook.update', { name: 'CI', url: 'https://x' })), 'changed the address of the outgoing webhook “CI”')
  assert.equal(describe(entry('outgoing_webhook.secret', { name: 'CI' })), 'made a new secret for the outgoing webhook “CI”')
  assert.equal(describe(entry('outgoing_webhook.delete', { name: 'CI' })), 'deleted the outgoing webhook “CI”')
  assert.equal(describe(entry('server.export', { files: true })), 'asked for an archive of the server, with its files')
  assert.equal(describe(entry('server.import', { from: 'chat.example.com', messages: 1234 })), 'imported the server from chat.example.com: 1,234 messages')
  assert.equal(describe(entry('server.import', { from: 'Discord', messages: 0, kind: 'discord', guildId: '1' })), 'brought the server in from Discord')
  assert.equal(describe(entry('server.theme', { theme: 'Abyss', partner: 'Papyrus' })), 'set the server’s theme to Abyss, and Papyrus for members on the other kind')
  assert.equal(describe(entry('server.theme', { theme: null, partner: null })), 'let members use their own themes in the server again')
  assert.equal(describe(entry('server.theme.upload', { name: 'Neon', replaced: 'Neon old' })), 'uploaded the theme Neon in place of Neon old')
  assert.equal(describe(entry('server.theme.remove', { name: 'Neon' })), 'removed the uploaded theme Neon')
  assert.equal(describe(entry('storage.claimed', {})), 'said the storage is this instance’s, so cleaning up can run')
  assert.equal(describe(entry('voice.line-out', { channel: 'Lounge' })), 'took Ana out of the line to talk in Lounge')
  assert.equal(describe(entry('voice.raid-mute', { count: 2, names: ['Fen', 'Cato'] })), 'muted everyone who joined in the last hour, 2 people: Fen and Cato')
  assert.equal(describe(entry('member.nickname', { from: null, to: 'Ace' })), 'gave Ana the nickname “Ace”')
  assert.equal(describe(entry('member.nickname', { from: 'Ace', to: 'Ana B' })), 'changed Ana’s nickname to “Ana B” (it was “Ace”)')
  assert.equal(describe(entry('member.nickname', { from: 'Ace', to: null })), 'took Ana’s nickname away (it was “Ace”)')
  assert.equal(describe(entry('member.profile.clear', { from: null, to: null })), 'cleared Ana’s server profile')
  assert.equal(describe(entry('member.profile.clear', { from: 'Ace', to: null })), 'cleared Ana’s server profile (the nickname was “Ace”)')
  assert.equal(describe(entry('voice.raid-unmute', { count: 1, names: ['Fen'] })), 'unmuted the 1 person the raid alert muted: Fen')
})

test('words as they were: counts, articles, ordinals', () => {
  assert.equal(describe(entry('member.timeout', { minutes: 60, reason: 'cool off', byAdmin: true })), 'timed Ana out for an hour, saying “cool off” as an instance Admin')
  assert.equal(describe(entry('member.timeout', { minutes: 10 })), 'timed Ana out for 10 minutes')
  assert.equal(describe(entry('member.ban', { until: null, reason: 'spam', byAdmin: true })), 'banned Ana as an instance Admin, saying “spam”')
  assert.equal(describe(entry('filter.add', { filter: 'Slurs', words: 1 })), 'added the filter “Slurs” (1 word)')
  assert.equal(describe(entry('filter.change', { filter: 'Slurs', was: 'Bad', words: 40, wordsBefore: 39 })), 'changed the filter “Slurs” (it was “Bad”): 40 words, from 39')
  assert.equal(describe(entry('user.role', { to: 'Admin', from: 'Host', undo: true })), 'made Ana an Admin (was a Host) (Undo)')
  assert.equal(describe(entry('user.role', { to: 'User', from: 'Host', take: 'Bram' })), 'made Ana a User (was a Host), as Host was taken from Bram')
  assert.equal(describe(entry('hosting.invite', { code: 'ab12', nth: 1, of: 5 })), 'made a host invite (ab12), the 1st of 5 this month')
  assert.equal(describe(entry('hosting.invite', { code: 'ab12', nth: 2, of: 5 })), 'made a host invite (ab12), the 2nd of 5 this month')
  assert.equal(describe(entry('hosting.invite', { code: 'ab12', nth: 3, of: 5 })), 'made a host invite (ab12), the 3rd of 5 this month')
  assert.equal(describe(entry('hosting.invite', { code: 'ab12', nth: 11, of: 20 })), 'made a host invite (ab12), the 11th of 20 this month')
  assert.equal(describe(entry('hosting.invite', { code: 'ab12', nth: 22, of: 30 })), 'made a host invite (ab12), the 22nd of 30 this month')
  assert.equal(describe(entry('hosting.take', { to: 'User', below: ['Fen', 'Cato'], choice: 'demote', cut: true })), 'made Ana a User (was a Host); the 2 Hosts they made, Fen and Cato, became Users too, and more below them kept it (the list stops 20 levels down)')
  assert.equal(describe(entry('hosting.take', { to: 'User', below: ['Fen'], choice: 'keep' })), 'made Ana a User (was a Host); the Host they made, Fen, kept Host')
  assert.equal(describe(entry('hosting.request.approve', { reply: 'Welcome aboard, and thank you for asking so nicely' })), 'approved Ana’s request to host servers: made Ana a Host (was a User), saying “Welcome aboard, and thank you for aski…”')
  assert.equal(describe(entry('storage.cleanup', { what: 'attachments', count: 4090, olderThan: '2y', bytes: 0, held: 12 })), 'removed 4,090 files in messages older than 2 years to make room, 0 MB (12 held back)')
  assert.equal(describe(entry('backup.schedule', { nightly: true, timeUtc: '09:15', keep: 7, before: { nightly: true, timeUtc: '03:00', keep: 3 } })), 'moved the nightly backup to 09:15 UTC and set the machine to keep 7 backups (it kept 3)')
  assert.equal(describe(entry('front.language', { language: 'es', was: 'en', off: ['ja'] })), 'set the front page’s language to Español (it was English); turned off 日本語')
  assert.equal(describe(entry('email.update', { host: 'smtp.example.com', port: 587, encryption: 'starttls', username: 'me', password: 'kept', hostWas: 'old.example.com' })), 'changed the email settings: smtp.example.com on port 587, STARTTLS, signing in as me with the saved password (it was old.example.com)')
})

test('what nobody did opens its line as a sentence; Who and Where', () => {
  const lockdown = entry('server.lockdown', { auto: true, minutes: 30 }, { actor: null, actorName: null })
  assert.equal(whoOf(lockdown), 'Automatic')
  assert.equal(describe(lockdown), 'the server locked down by itself for 30 minutes')
  assert.equal(describe(lockdown, { start: true }), 'The server locked down by itself for 30 minutes')
  assert.equal(describe(entry('instance.retention', { reports: 1, audit: 3 }), { start: true }), 'Removed what had passed its time: 1 report a year old, 3 audit log entries two years old')
  assert.equal(describe(entry('outgoing_webhook.off', { name: 'CI' }), { start: true }), 'The webhook “CI” was turned off: every call to it kept failing')
  // (1.0.0 fix round 3, read 2 S5: one whose responsible person is gone has its own words)
  assert.equal(describe(entry('outgoing_webhook.off', { name: 'CI', why: 'answerless' }), { start: true }), 'The webhook “CI” was turned off: whoever gave it its address is gone from this server')
  assert.equal(whoOf(entry('role.create', {}, { actor: null, actorName: 'Bo' })), 'Bo (deleted)')
  assert.equal(whoOf(entry('role.create', {}, { actor: null, actorName: null })), 'A deleted account')
  assert.equal(whereOf(entry('role.create', {}, { server: { id: null, name: 'Old' } })), 'Old (deleted)')
  assert.equal(whereOf(entry('instance.settings', {}, { server: null })), 'Instance')
})
