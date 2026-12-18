// Report a call problem (0.9.16): what a diagnostic may hold, and its line of plain words for Instance admin.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CallDiagnosticSchema, CreateCallReportSchema, callPathWords, callReportLine } from '../dist/index.js'

const at = '2026-10-16T20:00:00.000Z'
const base = {
  startedAt: at, endedAt: null, path: { relayed: true, protocol: 'tcp' }, minutes: 5,
  rttMs: { avg: 182.4, worst: 410 }, lossDownPct: { avg: 4.2, worst: 11 }, lossUpPct: { avg: 1.1, worst: 3 }, jitterMs: null,
  codec: 'opus', microphone: null, speakers: 'System default', client: 'Firefox 145 on Linux',
  settings: { mode: 'pushToTalk', noiseGate: false, autoSensitivity: true, noiseSuppression: true, echoCancellation: false },
  events: [], others: 0,
}
const d = (change) => ({ ...base, ...change })
const ok = (v) => CallDiagnosticSchema.safeParse(v).success

test('a diagnostic: its fields and nothing else, each bounded', () => {
  assert.equal(ok(base), true)
  assert.equal(ok({ ...base, audio: 'AAAA' }), false)
  assert.equal(ok(d({ path: { relayed: true, protocol: 'tcp', address: '203.0.113.9' } })), false)
  assert.equal(ok(d({ path: { relayed: null, protocol: 'quic' } })), false)
  assert.equal(ok(d({ events: Array.from({ length: 31 }, () => ({ at, what: 'reconnecting', why: null })) })), false)
  assert.equal(ok(d({ events: [{ at, what: 'ended', why: 'left', who: 'Ben' }] })), false)
  assert.equal(ok(d({ microphone: 'm'.repeat(201) })), false)
  assert.equal(ok(d({ rttMs: { avg: -1, worst: 2 } })), false)
  assert.equal(ok(d({ others: 1.5 })), false)
  assert.equal(CreateCallReportSchema.safeParse({ channelId: null, diagnostic: base, words: 'x'.repeat(1000) }).success, true)
  assert.equal(CreateCallReportSchema.safeParse({ channelId: null, diagnostic: base, words: 'x'.repeat(1001) }).success, false)
  assert.equal(CreateCallReportSchema.safeParse({ channelId: null, diagnostic: base, extra: 1 }).success, false)
})

test('how it connected, in words', () => {
  assert.equal(callPathWords({ relayed: true, protocol: 'tcp' }), 'Relayed over TCP')
  assert.equal(callPathWords({ relayed: false, protocol: 'udp' }), 'Direct over UDP')
  assert.equal(callPathWords({ relayed: true, protocol: null }), 'Relayed')
  assert.equal(callPathWords({ relayed: null, protocol: 'tls' }), 'Over TLS')
  assert.equal(callPathWords({ relayed: null, protocol: null }), 'Path unknown')
})

test('a report in a line: the path, the worse way’s loss, the round trip, the drops', () => {
  assert.equal(callReportLine(base), 'Relayed over TCP, 4.2% loss, 182 ms')
  assert.equal(callReportLine(d({ lossDownPct: { avg: 0, worst: 0 }, lossUpPct: { avg: 12.6, worst: 30 } })), 'Relayed over TCP, 13% loss, 182 ms')
  assert.equal(callReportLine(d({ lossDownPct: { avg: 0, worst: 0 }, lossUpPct: null })), 'Relayed over TCP, no loss, 182 ms')
  assert.equal(callReportLine(d({ rttMs: null, lossDownPct: null, lossUpPct: null, path: { relayed: null, protocol: null } })), 'Path unknown, no call statistics')
  const drop = (what) => ({ at, what, why: null })
  assert.equal(callReportLine(d({ events: [drop('reconnecting'), drop('reconnected')] })), 'Relayed over TCP, 4.2% loss, 182 ms, reconnected once')
  // A drop that started over after reconnecting is one drop; starting over without it is another
  assert.equal(callReportLine(d({ events: [drop('reconnecting'), drop('starting over'), drop('rejoined'), drop('starting over'), drop('rejoined')] })), 'Relayed over TCP, 4.2% loss, 182 ms, reconnected twice')
  assert.equal(callReportLine(d({ events: [drop('reconnecting'), drop('reconnected'), drop('reconnecting'), drop('reconnected'), drop('reconnecting')] })), 'Relayed over TCP, 4.2% loss, 182 ms, reconnected 3 times')
})
