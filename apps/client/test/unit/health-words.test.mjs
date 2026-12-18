// The server near its memory limit, as Health's summary, its Memory row and Home's card word it (0.10.2). The server
// says what would help (the limit, and how it is raised here with the next size up, or the machine's own memory when
// the machine is short), and lib/hostHealth's problemWords makes one sentence of each, with a link to the docs.
// A problem without those (a 0.10.1 server under a newer desktop app) keeps the sentence it had word for word: it
// names what that server's compose file reads, where SERVER_MEMORY does nothing. A way of raising it this app doesn't
// know reads as "where it was set".
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { problemWords } = await import('../../src/lib/hostHealth.ts')

const MiB = 1024 ** 2, GiB = 1024 ** 3
const LIMIT = 768 * MiB
const TITLE = 'Slandr’s server is at 94% of its memory limit'
const START = 'Docker stops it at its limit, 768 MB. Restarting the server frees what it holds for now. '
const LINK = { label: 'More about the server’s memory', url: 'https://docs.slandr.dev/self-hosting/troubleshooting#the-servers-memory' }
const server = (more) => ({ kind: 'memory', of: 'server', percent: 94, ...more })

const cases = [
  ['set under deploy/', server({ limit: LIMIT, raise: { how: 'deploy', to: '1g' } }),
    `${START}To give it more, set SERVER_MEMORY=1g in deploy/.env, then run deploy/update.sh --no-pull on the machine.`],
  ['set on a platform', server({ limit: LIMIT, raise: { how: 'platform', to: '1g' } }),
    `${START}To give it more, set SERVER_MEMORY=1g in your platform’s environment settings and deploy again.`],
  ['set elsewhere', server({ limit: LIMIT, raise: { how: 'elsewhere', to: '1g' } }),
    `${START}To give it more, raise the server container’s memory limit where it was set.`],
  ['the machine is short', server({ limit: LIMIT, machine: { total: GiB, available: 150 * MiB } }),
    `${START}A higher limit wouldn’t help yet: the machine has only 150 MB of its 1 GB available, so give the machine more memory first.`],
  ['a way of raising it newer than this app', server({ limit: LIMIT, raise: { how: 'kubernetes', to: '1g' } }),
    `${START}To give it more, raise the server container’s memory limit where it was set.`],
  ['under deploy/ with no size to name (16g)', server({ limit: 16 * GiB, raise: { how: 'deploy' } }),
    'Docker stops it at its limit, 16 GB. Restarting the server frees what it holds for now. To give it more, raise the server container’s memory limit where it was set.'],
  ['from 1g, the next is written 1536m', server({ limit: GiB, raise: { how: 'deploy', to: '1536m' } }),
    'Docker stops it at its limit, 1 GB. Restarting the server frees what it holds for now. To give it more, set SERVER_MEMORY=1536m in deploy/.env, then run deploy/update.sh --no-pull on the machine.'],
]
for (const [name, problem, line] of cases) {
  test(`the server near its limit: ${name}`, () => {
    assert.deepEqual(problemWords(problem), { tone: 'warn', title: TITLE, line, link: LINK })
  })
}

// What 0.10.1 said, and what an older server's problem still says
const BEFORE = 'Docker stops it at its limit. Restarting it frees what it holds; mem_limit in deploy/compose.yml raises it.'
const old = [
  ['no new fields', server({})],
  ['the limit alone', server({ limit: LIMIT })],
  ['a raise without the limit', server({ raise: { how: 'deploy', to: '1g' } })],
  ['the machine without the limit', server({ machine: { total: GiB, available: 150 * MiB } })],
]
for (const [name, problem] of old) {
  test(`an older server’s problem keeps the old sentence, and never says SERVER_MEMORY: ${name}`, () => {
    const words = problemWords(problem)
    assert.deepEqual(words, { tone: 'warn', title: TITLE, line: BEFORE })
    assert.equal(/SERVER_MEMORY/.test(words.line), false)
    assert.equal('link' in words, false)
  })
}

test('the short machine’s sentence never names the setting', () => {
  const words = problemWords(server({ limit: LIMIT, machine: { total: 4 * GiB, available: 300 * MiB } }))
  assert.equal(/SERVER_MEMORY|deploy\//.test(words.line), false)
  assert.match(words.line, /only 300 MB of its 4 GB available/)
})

test('the machine’s and Redis’s warnings are as they were, with no link', () => {
  assert.deepEqual(problemWords({ kind: 'memory', of: 'machine', percent: 93 }), { tone: 'warn', title: 'The machine’s memory is 93% used', line: 'Services may be stopped for want of it. Lower the call sizes in Voice and video, or give the machine more.' })
  const redis = problemWords({ kind: 'memory', of: 'redis', percent: 85 })
  assert.equal(redis.title, 'Redis is 85% full')
  assert.equal('link' in redis, false)
  // The new fields on another memory problem (never sent) change nothing
  assert.equal('link' in problemWords({ kind: 'memory', of: 'machine', percent: 93, limit: LIMIT, raise: { how: 'deploy', to: '1g' } }), false)
})

test('a service stopped at its memory limit names its own setting: SERVER_MEMORY for the server, the others as before (read N5)', () => {
  const oom = (service) => problemWords({ kind: 'service', service, state: 'oom' }).line
  assert.equal(oom('server'), 'Docker stopped it at its limit. Recent errors may say what it was doing; its limit is SERVER_MEMORY in deploy/.env.')
  assert.equal(oom('postgres'), 'Docker stopped it at its limit. Recent errors may say what it was doing; its limit is mem_limit in deploy/compose.yml.')
  assert.equal(oom('livekit'), 'Calls dropped. Raise its limit in deploy/.env (LIVEKIT_MEMORY), or lower the call sizes in Voice and video.')
})
