// Report a call problem (0.9.16): a short diagnostic of one call, gathered on
// the device that was in it and sent to the instance's Admins with the
// person's own words. No audio, no video, nobody else's names: the others in
// the call are a number.

import { z } from 'zod'

/** How long after leaving a call it can still be reported, on that device. */
export const CALL_REPORT_AFTER_MINUTES = 5
/** The person's own words, at most. */
export const CALL_REPORT_WORDS_MAX = 1000
/** How long a report is kept before the hourly sweep deletes it. */
export const CALL_REPORT_DAYS = 30
/** Reports one person can send in an hour (always on: each one lands in front of the Admins). */
export const CALL_REPORTS_PER_HOUR = 10

// An average and the worst over the minutes measured; null when nothing could be measured
const Stat = z.object({ avg: z.number().min(0).max(100_000), worst: z.number().min(0).max(100_000) }).strict().nullable()
const Words = (max: number) => z.string().trim().max(max)

/** What happened to the call along the way: LiveKit's own reconnects, the call started over (0.9.16), how it ended. */
export const CALL_EVENT_KINDS = ['reconnecting', 'reconnected', 'starting over', 'rejoined', 'ended'] as const
export type CallEventKind = (typeof CALL_EVENT_KINDS)[number]

export const CallDiagnosticSchema = z.object({
  // When the call began and ended on this device (endedAt null: it's still on)
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().nullable(),
  // How it connected (the selected ICE candidate pair): straight to the server, or relayed through TURN; over UDP,
  // TCP or TLS. null where the browser didn't say
  path: z.object({ relayed: z.boolean().nullable(), protocol: z.enum(['udp', 'tcp', 'tls']).nullable() }).strict(),
  // The minutes the numbers below cover (the call's last few, at most five)
  minutes: z.number().min(0).max(60),
  // Round trip to the server (ms); voice lost on its way to you and from you (%); jitter of what you hear (ms)
  rttMs: Stat,
  lossDownPct: Stat,
  lossUpPct: Stat,
  jitterMs: Stat,
  // The voice codec your microphone sent with ("opus"), and how your devices are named on this computer
  codec: Words(40).nullable(),
  microphone: Words(200).nullable(),
  speakers: Words(200).nullable(),
  // The browser or the desktop app, its version, and the system ("Chrome 141 on Windows")
  client: Words(200),
  // Voice settings as they were: voice activity or push to talk (the noise gate is voice activity's), automatic
  // sensitivity, the browser's noise suppression and echo cancellation
  settings: z.object({
    mode: z.enum(['voiceActivity', 'pushToTalk']),
    noiseGate: z.boolean(),
    autoSensitivity: z.boolean(),
    noiseSuppression: z.boolean(),
    echoCancellation: z.boolean(),
  }).strict(),
  // Reconnects and rejoins, with LiveKit's or the app's reason, oldest first
  events: z.array(z.object({ at: z.string().datetime(), what: z.enum(CALL_EVENT_KINDS), why: Words(120).nullable() }).strict()).max(30),
  // How many others were in the call at most: a count, never who
  others: z.number().int().min(0).max(100_000),
}).strict()
export type CallDiagnostic = z.infer<typeof CallDiagnosticSchema>

/** POST /api/voice/reports */
export const CreateCallReportSchema = z.object({
  // The call's channel, when it was a server's voice channel or stage (named to the Admins only if you can still see it)
  channelId: z.string().uuid().nullable(),
  diagnostic: CallDiagnosticSchema,
  words: Words(CALL_REPORT_WORDS_MAX).optional(),
}).strict()
export type CreateCallReport = z.infer<typeof CreateCallReportSchema>

/** A report as Instance admin → Call reports shows it (GET /api/instance/call-reports). */
export interface CallReportView {
  id: string
  createdAt: string
  // When an Admin first opened the page with it on; null: new
  readAt: string | null
  from: { id: string | null; name: string }
  // The server and channel, as they were named when it was sent; null outside one
  where: { serverName: string; channelName: string } | null
  // The diagnostic in a line of plain words (callReportLine)
  line: string
  words: string | null
  diagnostic: CallDiagnostic
}

const round = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10)
const PROTOCOL = { udp: 'UDP', tcp: 'TCP', tls: 'TLS' } as const

/** How it connected, in words: "Relayed over TCP", "Direct over UDP", "Relayed". */
export function callPathWords(path: CallDiagnostic['path']) {
  const over = path.protocol ? ` over ${PROTOCOL[path.protocol]}` : ''
  if (path.relayed === null) return path.protocol ? `Over ${PROTOCOL[path.protocol]}` : 'Path unknown' // i18n-english: a call report's technical details
  return `${path.relayed ? 'Relayed' : 'Direct'}${over}`
}

/**
 * A diagnostic in a line an Admin reads at a glance: "Relayed over TCP, 4%
 * loss, 180 ms, reconnected twice". The loss is the worse way's average over
 * the minutes measured, the time the round trip's.
 */
export function callReportLine(d: CallDiagnostic) {
  const parts = [callPathWords(d.path)]
  const loss = Math.max(d.lossDownPct?.avg ?? -1, d.lossUpPct?.avg ?? -1)
  if (loss >= 0) parts.push(loss === 0 ? 'no loss' : `${round(loss)}% loss`)
  if (d.rttMs) parts.push(`${Math.round(d.rttMs.avg)} ms`)
  // A drop: LiveKit reconnecting, or the call starting over without that first (one that started over after
  // reconnecting is the same drop)
  const drops = d.events.filter((e, i) => e.what === 'reconnecting' || (e.what === 'starting over' && d.events[i - 1]?.what !== 'reconnecting')).length
  if (drops) parts.push(drops === 1 ? 'reconnected once' : drops === 2 ? 'reconnected twice' : `reconnected ${drops} times`)
  if (loss < 0 && !d.rttMs) parts.push('no call statistics')
  return parts.join(', ')
}
