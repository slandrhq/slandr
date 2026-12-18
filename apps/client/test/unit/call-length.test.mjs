// A call report sent while still in the call (0.10.2). Its Call row counted a call with no end up to Date.now(), so
// Instance admin → Call reports showed a one-minute call as "75.6 hours, still on" days later, growing at each opening;
// the report's own header already counted to when it was sent. lib/callLength counts to `sentAt` once there is one.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { callMinutes, callRowWords, callNounWords } = await import('../../src/lib/callLength.ts')

// A stored report: a call started at 20:40, still on when it was sent a minute later; read three days and change after
const startedAt = '2026-11-27T20:40:00Z', sentAt = '2026-11-27T20:41:00Z'
const live = { startedAt, endedAt: null }
const later = Date.parse('2026-12-01T00:16:00Z')
// The Call row as it was counted before 0.10.2 (components/voice/CallDiagnosticList's minutesOf: no end, to now)
const before = Math.max(0, Math.round((later - Date.parse(startedAt)) / 60_000))

test('Before: a one-minute call still on when sent, read three days later, counted 4,536 minutes ("75.6 hours")', () => {
  assert.equal(before, 4536)
  assert.equal(callRowWords(live, null, undefined, later), '75.6 hours, still on')
})

test('After: the same report counts to when it was sent, however late it is read, and says so', () => {
  assert.equal(callMinutes(live, sentAt, later), 1)
  assert.equal(callMinutes(live, sentAt, later + 86_400_000), 1)
  assert.equal(callRowWords(live, null, sentAt, later), '1 minute, still on when it was sent')
  assert.equal(callRowWords(live, 'General in Felt Club', sentAt, later), 'General in Felt Club, 1 minute, still on when it was sent')
})

test('The send dialog (no sentAt): a live call still counts to now', () => {
  const now = Date.parse('2026-11-27T20:52:00Z')
  assert.equal(callMinutes(live, undefined, now), 12)
  assert.equal(callRowWords(live, null, undefined, now), '12 minutes, still on')
  assert.equal(callRowWords(live, 'General in Felt Club', null, now), 'General in Felt Club, 12 minutes, still on')
})

test('A call that ended counts to its end, sent or not', () => {
  const ended = { startedAt, endedAt: '2026-11-27T20:52:00Z' }
  assert.equal(callMinutes(ended, sentAt, later), 12)
  assert.equal(callMinutes(ended, undefined, later), 12)
  assert.match(callRowWords(ended, null, sentAt, later), /^12 minutes, ended at /)
})

test('A sent time before the start (a clock off) is no length, not a negative one', () => {
  assert.equal(callMinutes(live, '2026-11-27T20:30:00Z', later), 0)
  assert.equal(callRowWords(live, null, '2026-11-27T20:30:00Z', later), 'under a minute, still on when it was sent')
})

// N5 (fix round 1): a diagnostic whose start couldn't be read is stored with 1970 standing in for it (the server's
// diagnosticOf); counted from there it read "498836 hours, still on when it was sent" and "a 498,836-hour call"
const standIn = { startedAt: new Date(0).toISOString(), endedAt: null }
test('N5: a stand-in start (1970) is a length not known, in the Call row and in the report\'s own line', () => {
  assert.equal(callMinutes(standIn, sentAt, later), null)
  assert.equal(callRowWords(standIn, null, sentAt, later), 'length unknown, still on when it was sent')
  assert.equal(callRowWords(standIn, 'General in Felt Club', sentAt, later), 'General in Felt Club, length unknown, still on when it was sent')
  assert.match(callRowWords({ ...standIn, endedAt: '2026-11-27T20:52:00Z' }, null, sentAt, later), /^length unknown, ended at /)
  assert.equal(callNounWords(standIn, sentAt), 'length unknown')
  assert.equal(callMinutes({ startedAt: 'not a time', endedAt: null }, sentAt, later), null)
})

test('the report\'s own line still says the length before the noun', () => {
  assert.equal(callNounWords(live, sentAt), 'a 1-minute call')
  assert.equal(callNounWords({ startedAt, endedAt: '2026-11-27T20:52:00Z' }, sentAt), 'a 12-minute call')
  assert.equal(callNounWords({ startedAt, endedAt: '2026-11-27T20:40:20Z' }, sentAt), 'a call under a minute')
  assert.equal(callNounWords({ startedAt, endedAt: '2026-11-28T00:40:00Z' }, sentAt), 'a 4-hour call')
})

test('An end that can\'t be read is no length, never "NaN hours, ended at Invalid Date" (read round 2, N-C)', () => {
  const startedAt = '2026-11-27T20:40:00Z', sentAt = '2026-11-27T20:41:00Z', bad = { startedAt, endedAt: 'not a time' }
  assert.equal(callMinutes(bad, sentAt), null)
  assert.ok(!/NaN|Invalid/.test(callRowWords(bad, null, sentAt)), callRowWords(bad, null, sentAt))
  assert.ok(!/NaN|Invalid/.test(callNounWords(bad, sentAt)), callNounWords(bad, sentAt))
})
