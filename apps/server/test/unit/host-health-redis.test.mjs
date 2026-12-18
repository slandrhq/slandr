// Instance admin → Health shows Redis answering without its password (0.10.0 K5, fix round 1 S2): deploy/slandr
// doctor writes that check in an area of its own, `redis` (deploy/test/helper.test.sh holds doctor to it), and
// problemsOf ranks it with a stopped service, past the three other ✗ checks it shows. Before, the line was in the
// `containers` area, which problemsOf leaves to the services' rows and containersOf reads only as `<service> is …`,
// so Health showed nothing.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Only read (config.ts), never connected to
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-tests-only-not-a-secret-at-all-0000'
const { doctorOf } = await import('../../src/lib/hostHelper.ts')
const { problemsOf, containersOf } = await import('../../src/lib/hostHealth.ts')

const OPEN = 'Redis answers without its password (deploy/update.sh --no-pull starts it with the one in deploy/.env)'
const view = () => ({ helper: 'installed', answeredAt: new Date().toISOString(), services: [], certificate: null, memory: { machine: null, server: { used: 1, limit: null } } })
/** doctor --format kv on a machine with three other ✗ checks, every container running, and Redis open. */
const kv = (area) => [
  'version=0.10.0',
  'level=bad area=machine text=The disk is 97% full',
  'level=bad area=machine text=Docker is older than 24',
  'level=bad area=machine text=The clock is 5 minutes off',
  'level=ok area=containers text=redis is running and healthy',
  'level=ok area=containers text=server is running and healthy',
  `level=bad area=${area} text=${OPEN}`,
  'level=ok area=site text=The API answers',
  'result=bad',
].join('\n')

test('doctor writes the Redis password check in its own area', () => {
  const src = readFileSync(new URL('../../../../deploy/slandr', import.meta.url), 'utf8')
  const at = src.indexOf('bad "Redis answers without its password')
  assert.ok(at > 0, 'the check is in deploy/slandr')
  const areas = [...src.slice(0, at).matchAll(/(?:export SLANDR_AREA=|section )([a-z]+)/g)].map((m) => m[1])
  assert.equal(areas.at(-1), 'redis')
})

test('Health ranks Redis answering without its password among its problems, past the cap on checks', () => {
  const { checks } = doctorOf(kv('redis'), false)
  const problems = problemsOf(view(), checks)
  const texts = problems.filter((p) => p.kind === 'check').map((p) => p.text)
  assert.equal(texts[0], OPEN, 'Redis first')
  assert.equal(texts.length, 4, 'and the three others')
  assert.equal(containersOf(checks).has('Redis'), false)
  assert.deepEqual([...containersOf(checks).keys()].sort(), ['redis', 'server'])
})

test('a Redis that asks for its password is no problem', () => {
  const { checks } = doctorOf(kv('redis').replace(`level=bad area=redis text=${OPEN}`, 'level=ok area=redis text=Redis asks for its password'), true)
  assert.equal(problemsOf(view(), checks).filter((p) => p.kind === 'check').length, 3)
})
