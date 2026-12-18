// A client a release behind its server (0.9.20): the desktop app carries its own copy of the client, and the 0.9.18 one
// crashed on 0.9.19's Storage page over a row it didn't know. A value newer than the app shows something plain instead.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { known } from '../../src/lib/known.ts'
import { problemWords, serviceName, serviceShort, serviceTab, stateWords } from '../../src/lib/hostHealth.ts'
import { conditionLabel, factLines } from '../../src/lib/hosting.tsx'
import { eventText } from '../../src/lib/groups.ts'
import { problemIssueUrl } from '../../../../packages/shared/src/schemas/problemReports.ts'

test('known: the table’s value, or the fallback for a key it doesn’t have', () => {
  const ROWS = { pages: { name: 'Pictures and files on pages' } }
  assert.deepEqual(known(ROWS, 'pages', { name: 'x' }), { name: 'Pictures and files on pages' })
  assert.deepEqual(known(ROWS, 'hosting-logs', { name: 'hosting-logs' }), { name: 'hosting-logs' })
  assert.equal(known(ROWS, null, 'none'), 'none')
  assert.equal(known(ROWS, undefined, 'none'), 'none')
  // What every object inherits is no key of the table's
  assert.equal(known(ROWS, 'constructor', 'none'), 'none')
  assert.equal(known(ROWS, 'toString', 'none'), 'none')
  assert.equal(known(ROWS, '__proto__', 'none'), 'none')
})

test('Health: a service newer than the app goes by its id; a state newer than it in its own word, plainly', () => {
  assert.equal(serviceName('livekit'), 'Voice (LiveKit)')
  assert.equal(serviceName('meilisearch'), 'meilisearch')
  assert.equal(serviceShort('meilisearch'), 'meilisearch')
  assert.equal(serviceTab('meilisearch'), 'meilisearch')
  assert.deepEqual(stateWords('running'), ['Running', 'ok'])
  assert.deepEqual(stateWords('warming-up'), ['Warming up', 'plain'])
  // Its problems: the headline names it, and a kind or a state the app doesn't know still has words
  assert.equal(problemWords({ kind: 'service', service: 'meilisearch', state: 'stopped', at: null }).title, 'Meilisearch is stopped')
  assert.equal(problemWords({ kind: 'service', service: 'meilisearch', state: 'warming-up', at: null }).title, 'Something needs a look')
  assert.equal(problemWords({ kind: 'disk-smart' }).title, 'Something needs a look')
})

test('Hosting: a condition newer than the app goes by its key, ticked or not as the server says', () => {
  assert.equal(conditionLabel('age', 60), 'Account at least 60 days old')
  assert.equal(conditionLabel('phone', null), 'phone')
  assert.deepEqual(factLines({ servers: 1, conditions: [{ key: 'phone', ok: true, have: null, days: null }] }), [{ ok: true, text: 'phone' }])
})

test('a group’s event of a kind newer than the app is said plainly', () => {
  assert.equal(eventText({ kind: 'pinned' }, { id: 'u2', name: 'Mara' }, 'u1', new Map()), 'Mara changed the conversation')
  assert.equal(eventText({ kind: 'left' }, { id: 'u2', name: 'Mara' }, 'u1', new Map()), 'Mara left the group')
})

test('a problem report’s trail with a step newer than the app keeps its kind in the issue', () => {
  const r = { details: { version: '0.9.21', client: 'Slandr desktop 0.9.20 on Linux', screen: { width: 1080, height: 1920, scale: 1 }, theme: 'dark', route: '/admin/storage', page: 'instance admin', errors: [] },
    trail: [{ at: '2026-10-27T09:59:00.000Z', kind: 'host-invite', page: 'instance admin' }, { at: '2026-10-27T10:00:00.000Z', kind: 'send', page: 'channel' }] }
  const body = new URL(problemIssueUrl(r, 'example/slandr')).searchParams.get('steps')
  assert.ok(body.includes('1. host-invite (Control panel)') && body.includes('2. Pressed Send (channel)'), body)
  assert.ok(!body.includes('undefined'), body)
})
