// Instance admin → Health shows a firewall rule left open for LiveKit (0.10.0, S95): Update now, through the host
// helper, can't change ufw, so the rule from before 0.10.0 that lets anyone reach 7880 and 7883 stays; the update keeps
// LIVEKIT_FIREWALL in deploy/.env, and doctor (which the helper runs every six hours and on Check now) says it as a ✗ in
// an area of its own, `firewall` (deploy/test/turn.test.sh holds lib.sh's firewall_check to its words). problemsOf
// shows it with the other ✗ checks; with no line (ufw off, voice off, the rule narrow) there's nothing.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Only read (config.ts), never connected to
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-tests-only-not-a-secret-at-all-0000'
const { doctorOf } = await import('../../src/lib/hostHelper.ts')
const { problemsOf } = await import('../../src/lib/hostHealth.ts')

const OPEN = "This machine's firewall still lets anyone reach LiveKit's ports 7880 and 7883 at 172.17.0.1. On the machine: deploy/slandr firewall (sudo asks for your password)."
const view = () => ({ helper: 'installed', answeredAt: new Date().toISOString(), services: [], certificate: null, memory: { machine: null, server: { used: 1, limit: null } } })
const kv = (line) => ['version=0.10.0', 'level=ok area=containers text=livekit is running', 'level=ok area=voice text=LiveKit answers', line, 'result=bad'].filter(Boolean).join('\n')

test('lib.sh writes the line in the firewall area, as a ✗', () => {
  const src = readFileSync(new URL('../../../../deploy/lib.sh', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('firewall_check() {'))
  assert.ok(body.indexOf('export SLANDR_AREA=firewall') < body.indexOf('bad "This machine\'s firewall still lets anyone reach'))
  const slandr = readFileSync(new URL('../../../../deploy/slandr', import.meta.url), 'utf8')
  assert.match(slandr, /firewall_check \|\| failed=1/)
})

test('Health shows the open rule among its problems', () => {
  const { checks } = doctorOf(kv(`level=bad area=firewall text=${OPEN}`), false)
  assert.deepEqual(problemsOf(view(), checks).filter((p) => p.kind === 'check').map((p) => p.text), [OPEN])
})

test('a narrow rule, or no line, is no problem', () => {
  for (const line of ["level=ok area=firewall text=This machine's firewall lets only Slandr's containers (172.18.0.0/16) reach LiveKit's ports 7880 and 7883 at 172.17.0.1", '']) {
    const { checks } = doctorOf(kv(line), true)
    assert.equal(problemsOf(view(), checks).filter((p) => p.kind === 'check').length, 0)
  }
})
