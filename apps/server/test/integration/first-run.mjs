// Finishes first-run setup on a fresh instance (CI), so the suites have a
// Creator for their fixture invites, checking the setup code on the way.
// Does nothing on one already set up.
//   node apps/server/test/integration/first-run.mjs
// SETUP_CODE_CMD prints the code (default: the server package's setup-code
// script; in CI, the one inside the server container).
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const BASE = process.env.API_URL ?? 'http://localhost:3000'
// The instance's own Origin (0.10.0): Better Auth refuses a sign-up from any other page
const headers = { 'Content-Type': 'application/json', Origin: process.env.CLIENT_URL ?? 'http://localhost:5173' }
const post = (route, body) => fetch(`${BASE}${route}`, { method: 'POST', headers, body: JSON.stringify(body) })
const setup = (setupCode) => post('/api/auth/sign-up/email', { email: 'creator@test.local', password: 'password1234', name: 'Creator', instanceName: 'CI', setupCode })

const { instance } = await (await fetch(`${BASE}/api/instance`)).json()
if (instance.setupComplete) {
  console.log(`${instance.name} is already set up`)
  process.exit(0)
}

const [bin, ...args] = (process.env.SETUP_CODE_CMD ?? 'pnpm --silent --filter @slandr/server setup-code').split(' ')
const printed = spawnSync(bin, args, { cwd: REPO, encoding: 'utf8' })
const code = printed.stdout.trim()
let failed = 0
const expect = (what, want, got) => {
  const ok = want === got
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  expected ${want}, got ${got}`}`)
  if (!ok) failed++
}

expect('the setup-code command prints a code', true, printed.status === 0 && /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/.test(code))
expect('setup without the code is refused', 403, (await setup(undefined)).status)
expect('setup with a wrong code is refused', 403, (await setup('AAAA-AAAA-AAAA')).status)
expect('the check says a wrong code is wrong', 403, (await post('/api/instance/setup-code', { code: 'AAAA-AAAA-AAAA' })).status)
expect('the check accepts the code, in any case and spacing', 204, (await post('/api/instance/setup-code', { code: ` ${code.toLowerCase().replaceAll('-', ' ')} ` })).status)
const before = (await (await fetch(`${BASE}/api/instance`)).json()).instance
expect('still not set up', false, before.setupComplete)
// The sign-up check (0.10.0 k4c3): Off until setup (every migration leaves it Off), and setup's own sign-up needs no
// answer (its check is the setup code); setup turns Built in on, so every database made from empty has it once set up
expect('the sign-up check is off before setup', 'off', before.signUpCheck?.kind)
const res = await setup(code)
expect('setup with the code works, with no answer to the sign-up check', 200, res.status)
expect('setup turns the built-in sign-up check on', 'altcha', (await (await fetch(`${BASE}/api/instance`)).json()).instance.signUpCheck?.kind)
expect('the check refuses once set up', 409, (await post('/api/instance/setup-code', { code })).status)
if (res.status !== 200) console.error(`first-run setup failed: ${res.status} ${await res.text()}`)
// The nightly backup setup.sh chose (0.9.18): with BACKUP_NIGHTLY set for this script as for the server (CI), the
// server put it on the schedule when it started, before anyone had claimed the instance
if (res.status === 200 && process.env.BACKUP_NIGHTLY) {
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const backups = await (await fetch(`${BASE}/api/instance/backups`, { headers: { ...headers, Cookie: cookie } })).json()
  expect('the nightly backup from the environment is on the schedule', `${process.env.BACKUP_NIGHTLY === 'on'} ${process.env.BACKUP_TIME_UTC ?? '03:15'}`,
    `${backups.schedule?.nightly} ${backups.schedule?.timeUtc}`)
}
if (failed) process.exit(1)
console.log('first-run setup done: the Creator is creator@test.local')
