import { create } from 'zustand'
import { CALL_REPORT_AFTER_MINUTES, type CallDiagnostic, type CallEventKind } from '@slandr/shared'
import { clientName } from './clientName'
import { recordAction } from './actionTrail'
import { useVoiceSettings } from './voiceSettings'
import { useVoiceStore } from '../stores/voiceStore'

/**
 * What a call report sends (0.9.16, Report a call problem), kept as the call
 * goes, in memory and small: the last five minutes of the measurements the
 * call already takes every two seconds (voiceRoom's watchLoss), how it
 * connected, the codec, the microphone's name, the most others there were,
 * and the reconnects and rejoins with their reasons. The call's comings and
 * goings are read from the voice store, so nothing here depends on LiveKit;
 * voiceRoom hands in what only it can measure. Never audio, video or names.
 * The last call stays reportable for five minutes after it ends.
 */

type Sample = { at: number; down: number | null; up: number | null; rtt: number | null; jitter: number | null }
type CallLog = {
  serverId: string | null; channelId: string; startedAt: number; endedAt: number | null
  samples: Sample[]
  path: CallDiagnostic['path']
  codec: string | null
  // The microphone's device, and its name if the track gave one
  microphone: { id: string; label: string } | null
  others: number
  events: CallDiagnostic['events']
}

// Five minutes of two-second samples
const KEEP_MS = 5 * 60_000
const MAX_SAMPLES = 160
const MAX_EVENTS = 30

let log: CallLog | null = null

/** The call to report, if there is one: the one you're in, or the last one, for five minutes after it ended. */
export const useCallReport = create<{
  // The call a report would be about (where it was, and when it ended: null while it's on)
  call: { serverId: string | null; channelId: string; endedAt: number | null } | null
  // The dialog is open
  open: boolean
  show: () => void
  hide: () => void
}>((set) => ({
  call: null,
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}))

let forget: ReturnType<typeof setTimeout> | null = null
const event = (what: CallEventKind, why: string | null = null) => {
  if (!log) return
  log.events.push({ at: new Date().toISOString(), what, why })
  if (log.events.length > MAX_EVENTS) log.events.splice(1, log.events.length - MAX_EVENTS)
}

// The call's comings and goings, from the voice store: started (a join), dropped and back, ended (and why)
useVoiceStore.subscribe((s, before) => {
  const now = s.connection, was = before.connection
  if (now && !was) {
    // Joined, for Report a problem's trail (0.9.19, part eleven); left, below
    recordAction('call-join')
    if (forget) clearTimeout(forget)
    log = { serverId: now.serverId, channelId: now.channelId, startedAt: Date.now(), endedAt: null, samples: [], path: { relayed: null, protocol: null }, codec: null, microphone: null, others: 0, events: [] }
    useCallReport.setState({ call: { serverId: now.serverId, channelId: now.channelId, endedAt: null } })
    return
  }
  if (!now && was) recordAction('call-leave')
  if (!log) return
  if (now && was) {
    // Moved by a moderator: the same call, another channel
    if (now.channelId !== was.channelId) { log.channelId = now.channelId; useCallReport.setState({ call: { serverId: now.serverId, channelId: now.channelId, endedAt: null } }) }
    // A call that starts over from Connected (LiveKit gave up at once) says so itself, just before: one drop, not two
    const last = log.events[log.events.length - 1]?.what
    if (now.status === 'reconnecting' && was.status === 'connected' && last !== 'starting over') event('reconnecting') // i18n-english: a call report's details
    if (now.status === 'connected' && was.status === 'reconnecting') event(last === 'starting over' ? 'rejoined' : 'reconnected')
    return
  }
  if (!now && was) {
    // Why it ended: as the call's page says it, a join that never got through, or you left
    const problem = s.problem?.channelId === was.channelId ? s.problem.problem.kind : null
    const ended = s.ended?.channelId === was.channelId ? s.ended.reason : null
    event('ended', ended ?? (problem ? `couldn’t connect (${problem})` : was.status === 'connected' ? 'left' : `left while ${was.status}`)) // i18n-english: a call report's details
    log.endedAt = Date.now()
    const ending = log
    useCallReport.setState({ call: { serverId: ending.serverId, channelId: ending.channelId, endedAt: ending.endedAt } })
    // Reportable for five minutes after, then let go (unless the dialog has it open)
    forget = setTimeout(() => {
      if (log !== ending) return
      if (useCallReport.getState().open) return
      log = null
      useCallReport.setState({ call: null })
    }, CALL_REPORT_AFTER_MINUTES * 60_000)
  }
})

/** The call started over (voiceRoom's startOver): with why. */
export const callStartingOver = (why: string) => event('starting over', why.slice(0, 120))

/** One of watchLoss's measurements, every two seconds; null for what couldn't be measured this time. */
export function callSample(s: Omit<Sample, 'at'> & { path?: CallDiagnostic['path'] | null; codec?: string | null; microphone?: { id: string; label: string } | null; others: number }) {
  if (!log || log.endedAt) return
  const at = Date.now()
  log.samples.push({ at, down: s.down, up: s.up, rtt: s.rtt, jitter: s.jitter })
  while (log.samples.length > MAX_SAMPLES || (log.samples.length && log.samples[0].at < at - KEEP_MS)) log.samples.shift()
  if (s.path && (s.path.relayed !== null || s.path.protocol)) log.path = s.path
  if (s.codec) log.codec = s.codec
  if (s.microphone) log.microphone = s.microphone
  log.others = Math.max(log.others, s.others)
}

const stat = (values: (number | null)[], scale = 1) => {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).map((x) => Math.max(0, x * scale))
  if (!v.length) return null
  const r = (n: number) => Math.round(n * 10) / 10
  return { avg: r(v.reduce((a, b) => a + b, 0) / v.length), worst: r(Math.max(...v)) }
}

const devices = () => navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? Promise.resolve([] as MediaDeviceInfo[])

/** The microphone's name on this device, from the device the call opened. */
async function microphoneName(mic: CallLog['microphone']) {
  if (!mic) return null
  const named = (await devices()).find((d) => d.kind === 'audioinput' && d.deviceId === mic.id)?.label
  return named || mic.label || null
}

/** The speakers' name on this device: the one chosen in Voice settings, or the system's default. */
async function speakersName() {
  const chosen = useVoiceSettings.getState().speaker
  const named = (await devices()).find((d) => d.kind === 'audiooutput' && d.deviceId === (chosen || 'default'))?.label
  // i18n-english: a call report's details are for whoever reads the report, as Slandr wrote them
  if (chosen) return named || 'Chosen in Voice settings (no name given)' // i18n-english
  return named ? named.replace(/^Default - /, 'System default: ') : 'System default' // i18n-english
}

/** The report as it will be sent, gathered now: what the dialog shows, and posts. Null without a call to report. */
export async function gatherDiagnostic(): Promise<{ channelId: string; serverId: string | null; diagnostic: CallDiagnostic } | null> {
  const l = log
  if (!l) return null
  const s = useVoiceSettings.getState()
  const samples = l.samples
  // Each sample stands for its two seconds
  const span = samples.length ? (samples[samples.length - 1].at - samples[0].at + 2000) / 60_000 : 0
  return {
    channelId: l.channelId,
    serverId: l.serverId,
    diagnostic: {
      startedAt: new Date(l.startedAt).toISOString(),
      endedAt: l.endedAt ? new Date(l.endedAt).toISOString() : null,
      path: l.path,
      minutes: Math.min(5, Math.round(span * 10) / 10),
      rttMs: stat(samples.map((x) => x.rtt)),
      lossDownPct: stat(samples.map((x) => x.down), 100),
      lossUpPct: stat(samples.map((x) => x.up), 100),
      jitterMs: stat(samples.map((x) => x.jitter)),
      codec: l.codec,
      microphone: (await microphoneName(l.microphone))?.slice(0, 200) ?? null,
      speakers: (await speakersName()).slice(0, 200),
      client: clientName(),
      settings: {
        mode: s.mode, noiseGate: s.mode === 'voiceActivity', autoSensitivity: s.autoSensitivity,
        noiseSuppression: s.noiseSuppression, echoCancellation: s.echoCancellation,
      },
      events: l.events.map((e) => ({ ...e })),
      others: l.others,
    },
  }
}
