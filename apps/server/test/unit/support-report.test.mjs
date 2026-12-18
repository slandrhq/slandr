// A support report's server part (lib/supportReport.ts, 0.10.0 K9): how the machine's part is read (as data: a line of a
// log can't start a section, set a setting or end the part), and what the report keeps of it: no log line at all when
// the stored secrets couldn't be looked up (K9-D2), and every line cleaned with the values this process knows.
// deploy/test/report.test.sh runs the whole thing on a copy of deploy/.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ||= 'postgresql://slandr:unit-db-password-77@127.0.0.1:9/slandr'
process.env.BETTER_AUTH_SECRET ||= 'unit-test-secret-at-least-32-characters-long'
const { readMachineParts, machineReport, healthLines, whereFrom, cleanMachineParts, machinePartsJson, machinePartsFrom, appReport } = await import('../../src/lib/supportReport.ts')
const { knownSecret } = await import('../../src/lib/logClean.ts')

const part = [
  'v=1',
  'section=slandr',
  'line=Version: 0.10.0',
  'line=section=errors',
  'install=pi',
  'memory=4004864',
  'section=doctor',
  'line=✓ server is running and healthy',
  'line=env=STORAGE_DRIVER=s3',
  'section=nonsense',
  'line=dropped with its section',
  'log=web',
  'seen=3',
  'line=2026-11-08T10:00:00Z error: web says Stored-Webhook-Secret-889 failed for ada@example.com',
  'line=result=ok',
  'log=../etc',
  'line=a log with a name that isn\'t a service\'s',
  'env=STORAGE_DRIVER=disk',
  'env=BETTER_AUTH_SECRET=set',
  'env=-=',
  'result=ok',
].join('\n')

test('the machine\'s part is read as data: what a line says stays a line', () => {
  const p = readMachineParts(part)
  assert.deepEqual(p.sections.get('slandr'), ['Version: 0.10.0', 'section=errors'])
  assert.deepEqual(p.sections.get('doctor'), ['✓ server is running and healthy', 'env=STORAGE_DRIVER=s3'])
  assert.equal(p.sections.has('errors'), false)
  assert.deepEqual(p.logs.map((l) => [l.service, l.seen, l.lines.length]), [['web', 3, 2]])
  assert.deepEqual(p.env, [['STORAGE_DRIVER', 'disk'], ['BETTER_AUTH_SECRET', 'set'], ['-', '']])
  assert.equal(p.memoryKb, 4004864)
  assert.equal(p.install, 'pi')
  assert.equal(p.complete, true)
  assert.equal(readMachineParts('section=slandr\nline=x').complete, false)
  assert.equal(readMachineParts('install=../../x\nmemory=12e9').install, null)
})

test('a part far bigger than any machine sends is cut, not read whole', () => {
  const big = ['section=doctor', ...Array.from({ length: 30_000 }, (_, i) => `line=${i}`), 'log=web', ...Array.from({ length: 30_000 }, (_, i) => `line=${i}`)].join('\n')
  const p = readMachineParts(big)
  assert.equal(p.sections.get('doctor').length, 2000)
  assert.equal(p.logs[0].lines.length, 500)
})

const server = { health: ['Looked now'], mail: 'Mail server: not set', errors: [{ at: '2026-11-08T10:00:00.000Z', level: 'error', text: 'An honest error', count: 2 }], errorsSeen: 2 }

test('the stored secrets not looked up: no log line in the report, only how many', () => {
  const r = machineReport(readMachineParts(part), server, { madeAt: new Date('2026-11-08T12:00:00Z'), secretsKnown: false, why: "Postgres didn't answer" })
  assert.doesNotMatch(r, /web says|An honest error|Stored-Webhook/)
  assert.match(r, /^Left out: the server's own 2, web 2\.$/m)
  assert.match(r, /^Every log line \(the errors above are only counted\): the secrets kept in the database couldn't be looked up to take them out \(Postgres didn't answer\)\.$/m)
  assert.match(r, /^STORAGE_DRIVER +disk$/m)
  assert.match(r, /^BETTER_AUTH_SECRET +set$/m)
  assert.match(r, /^\(1 line not named as a setting, left out\)$/m)
  assert.match(r, /^Installed: A Raspberry Pi, from deploy\/$/m)
  assert.match(r, /^Memory: about 4 GB \(3,911 MB seen\)$/m)
})

test('looked up: the log lines in, each cleaned with the values this process knows (a stored one too), addresses cut', () => {
  knownSecret('Stored-Webhook-Secret-889')
  const r = machineReport(readMachineParts(part), server, { madeAt: new Date(), secretsKnown: true, why: '' })
  assert.match(r, /web says ‹secret› failed for ‹email›/)
  assert.doesNotMatch(r, /Stored-Webhook-Secret-889|ada@example\.com/)
  assert.match(r, /^ {2}2026-11-08 10:00:00 {2}error {2}An honest error \(2 times\)$/m)
  assert.match(r, /^\[web\] 3 errors and warnings in the last day, the newest 2 here$/m)
  assert.doesNotMatch(r, /^Left out:/m)
})

test('Health in lines: no server row (the report\'s own process isn\'t the server), the server\'s memory only from inside its container', () => {
  const view = {
    helper: 'installed', answeredAt: null, doctorAt: null, job: null, checkedAt: '2026-11-08T10:00:00.000Z',
    services: [{ id: 'server', state: 'running', ms: null, docker: null, restart: true, logs: true, upSeconds: 3 }, { id: 'postgres', state: 'answers', ms: 4, docker: null, restart: true, logs: true, bytes: 20 * 1048576 }],
    certificate: null, voice: null, memory: { machine: { total: 4 * 1073741824, available: 1073741824 }, server: { used: 300 * 1048576, limit: null } },
    disk: null, errors: { server: 1, services: [] }, videos: { waiting: 0, preparing: 0, oldestAt: null, bytes: 0, capBytes: 0, lanes: 0, failedToday: 0 },
    problems: [{ kind: 'video-service' }],
  }
  const lines = healthLines(view, { serverMemory: false })
  assert.equal(lines.some((l) => l.startsWith('server')), false)
  assert.ok(lines.includes('postgres: answers (answered in 4 ms, 20 MB)'))
  assert.equal(lines.some((l) => l.startsWith("The server's container")), false)
  assert.ok(lines.includes("Problem: the video service isn't answering: videos are refused"))
  assert.ok(healthLines(view).includes("The server's container: 300 MB used"))
})

test('the app\'s form (K9c): where a voice check ran from is read from its User-Agent, never more than a word', () => {
  assert.deepEqual(whereFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), { device: 'phone', browser: 'Safari' })
  assert.deepEqual(whereFrom('Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0'), { device: 'browser', browser: 'Firefox' })
  assert.deepEqual(whereFrom('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Slandr/0.10.0 Chrome/140.0 Electron/38.0 Safari/537.36'), { device: 'browser', browser: 'the desktop app' })
  assert.deepEqual(whereFrom(undefined), { device: 'browser', browser: 'a browser' })
})

test('the machine\'s part as a job keeps it: cleaned before it\'s stored, and read back as data (a made-up section or service dropped)', () => {
  knownSecret('Kept-Stored-Secret-4471')
  const parts = cleanMachineParts(readMachineParts('section=doctor\nline=✓ fine Kept-Stored-Secret-4471\nlog=web\nline=error at 198.51.100.23 for ada@example.com\nenv=PUBLIC_URL=https://x.example\nresult=ok'))
  const back = machinePartsFrom(JSON.parse(JSON.stringify(machinePartsJson(parts))))
  assert.deepEqual(back.sections.get('doctor'), ['✓ fine ‹secret›'])
  assert.deepEqual(back.logs[0].lines, ['error at 198.51.100.0/24 for ‹email›'])
  assert.equal(back.complete, true)
  const odd = machinePartsFrom({ sections: [['../etc', ['x']], ['doctor', [1, 'y']]], logs: [{ service: 'A B', lines: [] }], install: '../x' })
  assert.deepEqual([[...odd.sections.keys()], odd.sections.get('doctor'), odd.logs.length, odd.install], [['doctor'], ['', 'y'], 0, null])
  assert.equal(machinePartsFrom('nonsense'), null)
})

test('the app\'s form with the stored secrets never learned (the start\'s reading failed, and fails again): no log line, only how many (K9-D2, fix round 1)', async () => {
  const fail = () => { throw new Error('the database is away') }
  const db = new Proxy({}, { get: () => fail })
  const redis = { get: async () => null, lrange: async () => [], ping: async () => { throw new Error('away') }, info: async () => '' }
  const fastify = { db, redis, log: { info() {}, warn() {}, error() {}, debug() {} } }
  const parts = readMachineParts('section=slandr\nline=Version: 0.10.0\nlog=web\nseen=2\nline=2026-11-08T10:00:01Z error: relay said Unlearned-Stored-77 was wrong\nline=2026-11-08T10:00:02Z error: again\nresult=ok')
  const r = await appReport(fastify, { parts, machine: 'included', helper: 'installed' })
  const errors = r.sections.find((s) => s.id === 'errors').lines
  assert.deepEqual(errors, ['Left out: web 2.'])
  assert.ok(r.sections.find((s) => s.id === 'missing').lines.some((l) => /couldn't be read to take them out/.test(l)))
  assert.doesNotMatch(JSON.stringify(r), /Unlearned-Stored-77/)
})
