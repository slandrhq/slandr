// deploy/.env's nightly backup (0.9.18, lib/nightlyFromEnv.ts): taken once, never over a schedule set since.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nightlyFromEnv } from '../../src/lib/nightlyFromEnv.ts'

const fresh = { timeUtc: '03:15', scheduleSavedAt: null }

test('a fresh schedule takes deploy/.env: on at its time, or off', () => {
  assert.deepEqual(nightlyFromEnv({ BACKUP_NIGHTLY: 'on', BACKUP_TIME_UTC: '09:15' }, fresh), { nightly: true, timeUtc: '09:15' })
  assert.deepEqual(nightlyFromEnv({ BACKUP_NIGHTLY: 'off' }, fresh), { nightly: false, timeUtc: '03:15' })
})

test('nothing when deploy/.env says nothing, or something else', () => {
  assert.equal(nightlyFromEnv({}, fresh), null)
  assert.equal(nightlyFromEnv({ BACKUP_NIGHTLY: '' }, fresh), null)
  assert.equal(nightlyFromEnv({ BACKUP_NIGHTLY: 'yes' }, fresh), null)
})

test('a time that isn\'t HH:MM keeps the row\'s', () => {
  for (const t of ['9:15', '24:00', '09:60', '09:15;drop', '']) {
    assert.deepEqual(nightlyFromEnv({ BACKUP_NIGHTLY: 'on', BACKUP_TIME_UTC: t }, fresh), { nightly: true, timeUtc: '03:15' }, t)
  }
})

test('never again once the schedule was set: by an earlier start, the page, or deploy/backup.sh before the claim', () => {
  const saved = { timeUtc: '09:15', scheduleSavedAt: new Date('2026-10-19T12:00:00Z') }
  assert.equal(nightlyFromEnv({ BACKUP_NIGHTLY: 'on', BACKUP_TIME_UTC: '09:15' }, saved), null)
  assert.equal(nightlyFromEnv({ BACKUP_NIGHTLY: 'off' }, saved), null)
})
