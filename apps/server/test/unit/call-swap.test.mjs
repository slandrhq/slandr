// deploy/voice.sh meter on and off move the instance's camera places with call-sizes.js --swap (0.10.0 k11f,
// lib/callSizes.ts swapCallLimits). What it answers tells the script which moves were its own: `set` (moved, or before
// first-run setup already at the number, where the server's own start put deploy/.env's on the instance), `already`
// (there before, after setup: maybe an Admin's own), `kept` (another number). A stand-in database, no Postgres.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:1/unit'
process.env.BETTER_AUTH_SECRET ??= 'unit-auth-secret-unit-auth-secret-unit'

const { swapCallLimits } = await import('../../src/lib/callSizes.ts')

// The instance's row as the stand-in holds it: the update moves a column only where it has `from`
function standIn(row) {
  let pending
  const cols = { CALL_CAMERAS_PER_SERVER: 'perServer', CALL_CAMERAS: 'all' }
  return {
    row,
    update: () => ({ set: (v) => ({ where: () => ({ returning: async () => {
      const [key] = Object.keys(v).filter((k) => k !== 'updatedAt')
      const name = key === 'callCamerasPerServer' ? 'perServer' : 'all'
      if (row[name] !== pending.from) return []
      row[name] = v[key]; return [{ id: 1 }]
    } }) }) }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ n: row[pending.name], setupDone: row.setupDone }] }) }) }),
    expect(key, from) { pending = { from, name: cols[key] } },
  }
}
async function swap(db, ...args) {
  const out = []
  for (const a of args) { const [key, ft] = a.split('='); db.expect(key, Number(ft.split(':')[0])); out.push(...await swapCallLimits(db, [a])) }
  return out
}

test('moved where the instance has the scripts\' number: set', async () => {
  const db = standIn({ perServer: 5, all: 25, setupDone: new Date() })
  assert.deepEqual(await swap(db, 'CALL_CAMERAS_PER_SERVER=5:3', 'CALL_CAMERAS=25:15'), ['CALL_CAMERAS_PER_SERVER set 3', 'CALL_CAMERAS set 15'])
  assert.deepEqual([db.row.perServer, db.row.all], [3, 15])
})

test('after first-run setup, one at the number already is said as already (maybe an Admin\'s), another kept', async () => {
  const db = standIn({ perServer: 3, all: 20, setupDone: new Date() })
  assert.deepEqual(await swap(db, 'CALL_CAMERAS_PER_SERVER=5:3', 'CALL_CAMERAS=25:15'), ['CALL_CAMERAS_PER_SERVER already 3', 'CALL_CAMERAS kept 20'])
  assert.deepEqual([db.row.perServer, db.row.all], [3, 20])
})

test('before first-run setup, one at the number already was the server\'s start applying deploy/.env: set', async () => {
  const db = standIn({ perServer: 3, all: 15, setupDone: null })
  assert.deepEqual(await swap(db, 'CALL_CAMERAS_PER_SERVER=5:3', 'CALL_CAMERAS=25:15'), ['CALL_CAMERAS_PER_SERVER set 3', 'CALL_CAMERAS set 15'])
})

test('from and to the same only asks, before setup too', async () => {
  const db = standIn({ perServer: 5, all: 7, setupDone: null })
  assert.deepEqual(await swap(db, 'CALL_CAMERAS_PER_SERVER=5:5', 'CALL_CAMERAS=25:25'), ['CALL_CAMERAS_PER_SERVER already 5', 'CALL_CAMERAS kept 7'])
})
