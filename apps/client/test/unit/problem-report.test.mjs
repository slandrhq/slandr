// Report a problem (0.9.19, part eleven): what the device gathers. Errors scrubbed as Health's Recent errors are (and as
// the server will again: scrubbing twice changes nothing), the route with its ids taken out, the page's kind, and the
// trail: a ring of the last 20 actions, kinds only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ISSUE_FIELDS, ISSUE_TEMPLATE, PROBLEM_TRAIL_MAX, problemRoute, problemIssueUrl, scrubLogLine } from '@slandr/shared'

// lib/desktop.ts reads window as it loads: none here, so the browser's
globalThis.window ??= {}
const { pageKind, scrubError, describeError, recordError, recordRequestError, recentErrors, clearRecentErrors } = await import('../../src/lib/problemDetails.ts')
const { makeTrail } = await import('../../src/lib/actionTrail.ts')

// (1.0.0) The issue is the repository's bug form, its fields filled by id: every field's text, as GitHub will show them
const issueText = (url) => ISSUE_FIELDS.map((id) => new URL(url).searchParams.get(id) ?? '').join('\n')

test('an error is scrubbed: tokens, codes, query strings, emails and addresses out; one line; at most 500', () => {
  const line = scrubError('GET /api/invites/Zx81kQ?token=s3cr3t failed for uma@example.com\n  at 203.0.113.77 Bearer abcdefghijklmnop')
  assert.equal(line, 'GET /api/invites/‹code›?‹query› failed for ‹email› at 203.0.113.0/24 Bearer ‹secret›')
  assert.equal(scrubError('x'.repeat(900)).length, 500)
  // What the server does again (its cleanLine is scrubLogLine and its own secrets) changes nothing
  assert.equal(scrubLogLine(line), line)
})

test('the last five errors are kept, oldest first; a failed request names its route, never its ids or query', () => {
  clearRecentErrors()
  for (let i = 1; i <= 7; i++) recordError(`TypeError: number ${i}`)
  assert.deepEqual(recentErrors().map((e) => e.text), ['TypeError: number 3', 'TypeError: number 4', 'TypeError: number 5', 'TypeError: number 6', 'TypeError: number 7'])
  recordRequestError('get', '/api/servers/0b8c1f2a-1111-4222-8333-944445555666/channels?after=2026', 502)
  recordRequestError('POST', '/api/s/radio-club/join', null)
  assert.deepEqual(recentErrors().slice(-2).map((e) => e.text), ['GET /api/servers/:id/channels failed: the server answered 502', 'POST /api/s/:id/join failed: no answer'])
  clearRecentErrors()
})

test('a route keeps the app’s own words, everything else is :id', () => {
  assert.deepEqual(['/channels/1d2e/9f8a', '/settings/voice', '/servers/abc/settings/roles', '/s/radio-club', '/i/AbC123', '/admin/problem-reports', '/dms/7/call?x=1#y', '/'].map(problemRoute),
    ['/channels/:id/:id', '/settings/voice', '/servers/:id/settings/roles', '/s/:id', '/i/:id', '/admin/problem-reports', '/dms/:id/call', '/'])
})

test('a page’s kind, never which', () => {
  assert.deepEqual(['/', '/home', '/channels/a/b', '/channels/a/b/settings/permissions', '/dms/x', '/settings/voice', '/servers/a/settings', '/servers/find', '/servers/a/media', '/admin/users', '/friends', '/login', '/s/club', '/bots/x'].map(pageKind),
    ['home', 'home', 'channel', 'channel settings', 'conversation', 'account settings', 'server settings', 'find servers', 'media', 'instance admin', 'friends', 'sign-in', 'other', 'other'])
})

test('the trail is a ring of the last 20, kinds and pages only, oldest first', () => {
  const t = makeTrail()
  const start = Date.parse('2026-10-26T10:00:00Z')
  for (let i = 0; i < 25; i++) t.record(i % 2 ? 'send' : 'channel', 'channel', new Date(start + i * 1000))
  const list = t.list()
  assert.equal(list.length, PROBLEM_TRAIL_MAX)
  assert.equal(list[0].at, new Date(start + 5000).toISOString())
  assert.deepEqual(Object.keys(list[0]).sort(), ['at', 'kind', 'page'])
  list[0].kind = 'react'
  assert.equal(t.list()[0].kind, 'send', 'a copy, not the ring itself')
  t.clear()
  assert.deepEqual(t.list(), [])
})

test('Send to Slandr’s developers: no link while the repository is unset; with one, the details and the trail only', () => {
  const r = { details: { version: '0.9.19', client: 'Firefox 145 on Linux', screen: { width: 1080, height: 1920, scale: 1 }, theme: 'dark', route: '/channels/:id/:id', page: 'channel', errors: [{ at: '2026-10-26T10:00:00.000Z', text: 'TypeError: x is undefined' }] },
    trail: [{ at: '2026-10-26T09:59:00.000Z', kind: 'send', page: 'channel' }], words: 'my secret words', from: { name: 'Uma Reyes' } }
  assert.equal(problemIssueUrl(r, ''), null)
  assert.equal(problemIssueUrl(r, 'not a repo'), null)
  const url = new URL(problemIssueUrl(r, 'example/slandr'))
  assert.equal(`${url.origin}${url.pathname}`, 'https://github.com/example/slandr/issues/new')
  const body = issueText(url)
  assert.equal(url.searchParams.get('title'), 'Problem report: channel on Firefox 145 on Linux')
  assert.ok(body.includes('- Slandr: 0.9.19') && body.includes('TypeError: x is undefined') && body.includes('Pressed Send (channel)'), body)
  assert.ok(!body.includes('my secret words') && !body.includes('Uma'), 'never their words or name')
  // A step this copy doesn't know, even one named like an object's own property, is shown by its name (0.9.20)
  const odd = issueText(problemIssueUrl({ ...r, trail: [{ at: r.trail[0].at, kind: 'constructor', page: 'home' }, { at: r.trail[0].at, kind: 'teleport', page: 'home' }] }, 'example/slandr'))
  assert.ok(odd.includes('1. constructor (home)') && odd.includes('2. teleport (home)'), odd)
  // (0.10.0 E3-1) the encryption curves, once the page loaded encryption, and no line before
  assert.ok(!body.includes('Encryption curves'), body)
  const curves = issueText(problemIssueUrl({ ...r, details: { ...r.details, curves: 'noble' } }, 'example/slandr'))
  assert.ok(curves.includes('- Encryption curves: Built in (Web Crypto refused a key)'), curves)
  // (0.10.0 R) the page kind 'instance admin' is still the value kept and sent, and reads as the Control panel
  const panel = { ...r, details: { ...r.details, route: '/admin/users', page: 'instance admin' }, trail: [{ at: r.trail[0].at, kind: 'page', page: 'instance admin' }] }
  const panelUrl = new URL(problemIssueUrl(panel, 'example/slandr'))
  const panelBody = issueText(panelUrl)
  assert.equal(panelUrl.searchParams.get('title'), 'Problem report: Control panel on Firefox 145 on Linux')
  assert.ok(panelBody.includes('- Page: Control panel (/admin/users)') && panelBody.includes('1. Opened a page (Control panel)'), panelBody)
  assert.ok(!/instance admin/i.test(panelBody), panelBody)
  assert.equal(pageKind('/admin/users'), 'instance admin')
})

// 1.0.0 (export part B, R2-S1): the public repository's new-issue page is its bug form only, with blank issues off. A
// form ignores `body`, and a link without `template` can land on the template chooser, so the link names the form and
// fills its fields by the ids bug.yml gives them
test('Send to Slandr’s developers opens the bug form by name and fills its fields by id, with no body', () => {
  const form = readFileSync(new URL('../../../../.github/ISSUE_TEMPLATE/bug.yml', import.meta.url), 'utf8')
  const ids = [...form.matchAll(/^ {4}id: (\S+)$/gm)].map((m) => m[1])
  assert.deepEqual(ids, ['what', 'steps', 'version', 'where', 'report', 'more'], 'bug.yml’s field ids, as the link names them')
  assert.equal(ISSUE_TEMPLATE, 'bug.yml')
  assert.ok(ISSUE_FIELDS.every((id) => ids.includes(id)), `${ISSUE_FIELDS} in ${ids}`)
  const options = form.slice(form.indexOf('id: where')).split(/\n {2}- type:/)[0]
  const r = { details: { version: '1.0.0', client: 'Firefox 145 on Linux', screen: { width: 1080, height: 1920, scale: 1 }, theme: 'dark', route: '/channels/:id/:id', page: 'channel', errors: [{ at: '2026-10-26T10:00:00.000Z', text: 'TypeError: x is undefined' }] },
    trail: [{ at: '2026-10-26T09:59:00.000Z', kind: 'send', page: 'channel' }], words: 'my secret words', from: { name: 'Uma Reyes' } }
  const url = new URL(problemIssueUrl(r, 'example/slandr'))
  const q = url.searchParams
  assert.equal(q.get('template'), 'bug.yml')
  assert.equal(q.has('body'), false, 'a form ignores body')
  assert.deepEqual([...q.keys()], ['template', 'title', 'what', 'steps', 'version', 'where', 'report'])
  assert.ok([...q.keys()].filter((k) => k !== 'template' && k !== 'title').every((k) => ids.includes(k)), 'every other parameter is one of the form’s ids')
  assert.equal(q.get('version'), '1.0.0')
  assert.ok(q.get('what').includes('TypeError: x is undefined') && q.get('what').includes('Describe what went wrong here'), q.get('what'))
  assert.equal(q.get('steps'), '### What they did before (oldest first)\n1. Pressed Send (channel)')
  assert.ok(q.get('report').startsWith('### Technical details\n- Slandr: 1.0.0\n- App: Firefox 145 on Linux'), q.get('report'))
  assert.equal(q.get('where'), 'In the browser')
  assert.ok(![...q.values()].some((v) => v.includes('my secret words') || v.includes('Uma')), 'never their words or name')
  // Where it happens: one of the form's own options, and only where the app's name says for sure
  const where = (client) => new URL(problemIssueUrl({ ...r, details: { ...r.details, client } }, 'example/slandr')).searchParams.get('where')
  assert.equal(where('Slandr desktop 1.0.0 (Chrome 140) on Windows'), 'In the desktop app')
  assert.equal(where('Safari 18.2, installed app on iOS'), 'In the installed app on a phone')
  assert.equal(where('Chrome 140, installed app on Android'), 'In the installed app on a phone')
  assert.equal(where('Chrome 140, installed app on Windows'), null)
  assert.equal(where(''), null)
  for (const w of ['In the browser', 'In the desktop app', 'In the installed app on a phone']) assert.ok(options.includes(`- ${w}\n`), w)
  // No version known: the form's version field is left for the Admin
  assert.equal(new URL(problemIssueUrl({ ...r, details: { ...r.details, version: '' } }, 'example/slandr')).searchParams.has('version'), false)
})

test('1.0.0: the client has no encryption curves to report (lib/e2ee/curves.ts is gone, and the details never carry them)', async () => {
  const { readFileSync, existsSync } = await import('node:fs')
  assert.equal(existsSync(new URL('../../src/lib/e2ee/curves.ts', import.meta.url)), false)
  assert.doesNotMatch(readFileSync(new URL('../../src/lib/problemDetails.ts', import.meta.url), 'utf8'), /curves:/)
})

// 0.9.19, part twelve (the second reader of part eleven): an address's host goes and its path becomes a route, UUIDs and
// other long ids are ‹id›; a refused request (an ApiError) is only its status and code; the issue's link stays short
// enough for GitHub, and its trail is an order without times
test('an error line: the host out, the path a route, UUIDs and long ids out', () => {
  const line = scrubError('fetch https://chat.example.com/api/servers/0b8c1f2a-1111-4222-8333-944445555666/emoji/k3j29dk20slq failed; message 7f3e2a10-aaaa-4bbb-8ccc-111122223333 at getElementById')
  assert.equal(line, 'fetch ‹host›/api/servers/:id/emoji/:id failed; message ‹id› at getElementById')
  assert.equal(scrubError(line), line)
})

test('a refused request is only its status and code: its message can echo what was typed', () => {
  class ApiError extends Error { constructor(status, message, body) { super(message); this.name = 'ApiError'; this.status = status; this.body = body } }
  assert.equal(describeError(new ApiError(409, 'An emoji named “uma_secret_plan” is already here.', { code: 'NAME_TAKEN' })), 'ApiError 409 NAME_TAKEN')
  assert.equal(describeError(new ApiError(400, 'Bad “words”', {}), 'Unhandled: '), 'Unhandled: ApiError 400')
  assert.equal(describeError(new TypeError('x is undefined')), 'TypeError: x is undefined')
})

test('the issue’s link stays under 7,500 bytes, the trail in order without times', () => {
  const long = (i) => `Error ${i}: ${'a very long line that keeps going '.repeat(20)}`.slice(0, 500)
  const r = { details: { version: '0.9.19', client: 'Firefox 145 on Linux', screen: { width: 1080, height: 1920, scale: 1 }, theme: 'dark', route: '/channels/:id/:id', page: 'channel',
    errors: Array.from({ length: 5 }, (_, i) => ({ at: '2026-10-26T10:00:00.000Z', text: long(i) })) },
  trail: Array.from({ length: 20 }, (_, i) => ({ at: `2026-10-26T09:${String(10 + i).padStart(2, '0')}:00.000Z`, kind: 'send', page: 'channel' })) }
  const url = problemIssueUrl(r, 'example/slandr')
  assert.ok(url.length <= 7500, `${url.length}`)
  const body = issueText(url)
  assert.ok(body.includes('1. Pressed Send (channel)') && body.includes('20. Pressed Send (channel)'))
  assert.ok(!/09:\d\d/.test(body) && !body.includes('2026-10-26'), 'no times')
})

// Part twelve's second read: an id is two digits or more among letters (or a UUID); error codes, words and a chunk's
// readable name stay, so the line still says what went wrong
test('ids go, words and codes stay: net::ERR_*, CamelCase, a Vite chunk’s name; real ids and UUIDs out', () => {
  const kept = ['net::ERR_NAME_NOT_RESOLVED at fetch', 'ERR_HTTP2_PROTOCOL_ERROR', 'getElementById is not a function', 'CamelCaseWordsHere broke', 'Firefox 145 on Linux', 'ResizeObserver loop limit exceeded']
  for (const l of kept) assert.equal(scrubError(l), l)
  assert.equal(scrubError('TypeError: Failed to fetch dynamically imported module ChatPage-D3kFq9zA.js'), 'TypeError: Failed to fetch dynamically imported module ChatPage-‹id›.js')
  assert.equal(scrubError('message k3j29dk20slq, 7f3e2a10-aaaa-4bbb-8ccc-111122223333, 0123abcd4567 and deadbeef42'), 'message ‹id›, ‹id›, ‹id› and ‹id›')
})

// Part twelve's last read: 16 characters or more need only one digit to be an id; JavaScript's own names stay
test('ids by length: one digit is enough from 16 characters; Float32Array, base64url and ECMAScript2015 stay', () => {
  assert.equal(scrubError('new Float32Array(4), Uint16Array, BigInt64Array, base64url, ECMAScript2015'), 'new Float32Array(4), Uint16Array, BigInt64Array, base64url, ECMAScript2015')
  assert.equal(scrubError('session abcdefghijklmnop1q and xyzabcde1f'), 'session ‹id› and xyzabcde1f')
})
