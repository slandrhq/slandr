// /state/schedule.json changed by two processes at once (read F8 round 3 S3): `slandr-backup schedule` (docker exec,
// its own process) writes the heard word for its own save while the service's tick, in another process, reads the
// mark, changes it and writes it back. Every change of the one is kept beside the other's, never written over with
// what was read before it; and a reader never sees a half-written file.
//   pnpm --filter @slandr/backup test
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = mkdtempSync(path.join(process.env.BACKUP_UNIT_DIR || tmpdir(), 'slandr-mark-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const envFile = path.join(dir, '.env')
writeFileSync(envFile, '')
process.env.ENV_FILE = envFile
process.env.STATE_DIR = dir
for (const k of ['BETTER_AUTH_SECRET', 'BETTER_AUTH_PREVIOUS_SECRETS', 'BETTER_AUTH_ROTATED_AT', 'HOST_ADDRESSES']) delete process.env[k]
const here = path.dirname(fileURLToPath(import.meta.url))
const schedule = path.join(here, '../src/schedule.ts')
const { changeMark } = await import(schedule)

// The tick, in a process of its own, as tight as it goes: each change keeps what it read and counts itself
const TICK = `
const { changeMark } = await import(${JSON.stringify(schedule)})
let n = 0
for (;;) await changeMark((m) => ({ ...(m ?? {}), applied: { nightly: true, timeUtc: '03:15', keep: 3 }, ticks: ++n }))
`

test('the command line\'s change of the mark beside the service\'s tick in another process: never lost, never half-written (40 tries)', async () => {
  writeFileSync(path.join(dir, 'schedule.json'), '{}\n')
  const tick = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', TICK], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] })
  let tickErr = ''
  tick.stderr.on('data', (d) => { tickErr += d })
  try {
    // the tick going first
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 50))
      try { if (JSON.parse(readFileSync(path.join(dir, 'schedule.json'), 'utf8')).ticks > 20) break } catch { /* being written */ }
    }
    let lost = 0, torn = 0
    const tries = 40
    for (let i = 1; i <= tries; i++) {
      await changeMark((m) => ({ ...(m ?? {}), heard: { savedAt: i, at: Date.now() }, own: i }))
      await new Promise((r) => setTimeout(r, 30))
      let m
      try { m = JSON.parse(readFileSync(path.join(dir, 'schedule.json'), 'utf8')) } catch { torn++; continue }
      if (m.heard?.savedAt !== i || m.own !== i) lost++
    }
    console.log(`        (${tries} tries beside the tick: ${lost} lost, ${torn} half-written; the tick's error output: ${tickErr.trim().split('\n')[0] || 'none'})`)
    assert.deepEqual({ lost, torn }, { lost: 0, torn: 0 })
  } finally {
    tick.kill()
  }
})
