import { useEffect, useId, useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { tk, type VoiceCheckOutcome, type VoiceTestToken } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'

/**
 * The voice check from this browser (0.9.18, Instance admin → Health; slice 11 puts it on the first-run page too):
 * what a member's app does, from where the Creator is. A throwaway room (POST /api/instance/host/voice-test-token),
 * joined with livekit-client the way a call joins: the connection to voice, then a tone (made here, never played)
 * sent to it, read back from WebRTC's own statistics: whether it went straight over UDP or fell back to TCP, whether
 * LiveKit answered for what it got (its receiver reports), and, where TURN is set up, the same again through TURN
 * alone. The machine can't test this itself (from inside, a router that doesn't loop back fails what works outside,
 * and UDP can't be tried at all), so the vantage point is the browser; a phone on mobile data is a stranger's.
 * Built from livekit-client's Room rather than its ConnectionCheck, whose WebRTC check passes over TCP alone and so
 * can't tell a closed UDP range from an open one.
 *
 * Its words are the app's namespace, not Instance admin's (0.9.20): the first-run page draws it too, where Instance
 * admin's words aren't loaded.
 */

type StepState = 'idle' | 'now' | 'ok' | 'bad' | 'skip'
// What a step says beside it: a word (drawn in the language of the moment), a time to answer ("24 ms"), or a time
// there and back ("under 1 ms" on the same machine)
type Note = '' | 'no-answer' | 'works' | 'nothing-back' | 'not-set-up' | 'clear' | 'over-tcp' | 'through-turn' | { ms: number } | { rtt: number }
interface Step { label: string; state: StepState; note: Note }
type Outcome = { kind: 'passed'; ms: number | null } | { kind: 'udp'; udp: string | null; turn: boolean } | { kind: 'none'; why: string } | { kind: 'unreachable'; why: string }

// (labels translated where drawn)
const START: Step[] = [
  { label: tk('Connecting to voice'), state: 'idle', note: '' },
  { label: tk('Sending over UDP'), state: 'idle', note: '' },
  { label: tk('TURN over TCP 443'), state: 'idle', note: '' },
  { label: tk('Sending and hearing back'), state: 'idle', note: '' },
]

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** A time there and back: "24 ms", or "under 1 ms" on the same machine */
const msWords = (ms: number) => (ms < 1 ? i18n.t('under 1 ms') : i18n.t('{{ms}} ms', { ms: Math.round(ms) }))
/** A step's note, in words */
function noteWords(note: Note) {
  const t = i18n.t.bind(i18n)
  if (typeof note === 'object') return 'ms' in note ? t('{{ms}} ms', { ms: note.ms }) : msWords(note.rtt)
  switch (note) {
    case 'no-answer': return t('no answer')
    case 'works': return t('works')
    case 'nothing-back': return t('nothing came back')
    case 'not-set-up': return t('not set up here')
    case 'clear': return t('clear')
    case 'over-tcp': return t('over TCP')
    case 'through-turn': return t('through TURN')
    default: return ''
  }
}

/**
 * A tone to send: an oscillator into a stream, never connected to the speakers, on the check's one AudioContext (made
 * in the click itself: a phone's browser starts one only from a tap, and the TURN attempt comes long after it).
 */
function tone(ctx: AudioContext) {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  gain.gain.value = 0.3
  const dest = ctx.createMediaStreamDestination()
  osc.frequency.value = 440
  osc.connect(gain).connect(dest)
  osc.start()
  return { track: dest.stream.getAudioTracks()[0], stop: () => { try { osc.stop() } catch { /* already stopped */ } } }
}

interface Path { protocol: string | null; type: string | null; rtt: number | null; sent: number; heardBack: boolean; heardRtt: number | null }

/** What the sender's statistics say: the candidate pair in use (UDP or TCP, straight or relayed) and whether LiveKit reported receiving. */
async function pathOf(sender: RTCRtpSender | undefined): Promise<Path> {
  const out: Path = { protocol: null, type: null, rtt: null, sent: 0, heardBack: false, heardRtt: null }
  if (!sender) return out
  const report = await sender.getStats()
  const all = new Map<string, Record<string, unknown>>()
  report.forEach((s: Record<string, unknown>) => all.set(s.id as string, s))
  let selected: string | undefined
  for (const s of all.values()) if (s.type === 'transport' && typeof s.selectedCandidatePairId === 'string') selected = s.selectedCandidatePairId
  for (const s of all.values()) {
    if (s.type === 'candidate-pair' && (s.id === selected || s.selected === true || (!selected && s.nominated && s.state === 'succeeded'))) {
      const local = all.get(s.localCandidateId as string)
      out.protocol = (local?.protocol as string) ?? null
      out.type = (local?.candidateType as string) ?? null
      out.rtt = typeof s.currentRoundTripTime === 'number' ? s.currentRoundTripTime * 1000 : null
    }
    if (s.type === 'outbound-rtp') out.sent = Number(s.packetsSent ?? 0)
    if (s.type === 'remote-inbound-rtp') {
      out.heardBack = true
      if (typeof s.roundTripTime === 'number') out.heardRtt = s.roundTripTime * 1000
    }
  }
  return out
}

/** Join, send the tone for a few seconds, read the path; then leave. `relay`: through TURN alone. */
async function trySending(ctx: AudioContext, url: string, token: string, relay: boolean, onSignal?: (ms: number) => void) {
  const { Room, RoomEvent, LocalAudioTrack, Track } = await import('livekit-client')
  const room = new Room({ adaptiveStream: false, dynacast: false })
  const t0 = performance.now()
  room.once(RoomEvent.SignalConnected, () => onSignal?.(Math.round(performance.now() - t0)))
  const sound = tone(ctx)
  let track: InstanceType<typeof LocalAudioTrack> | null = null
  try {
    await room.connect(url, token, { autoSubscribe: false, maxRetries: 0, peerConnectionTimeout: 10_000, websocketTimeout: 10_000, ...(relay && { rtcConfig: { iceTransportPolicy: 'relay' } }) })
    const connectedMs = Math.round(performance.now() - t0)
    track = new LocalAudioTrack(sound.track, undefined, true)
    // As a microphone: the token publishes nothing else
    await room.localParticipant.publishTrack(track, { dtx: false, red: false, name: 'voice-check', source: Track.Source.Microphone })
    // LiveKit's first receiver report comes a second or two in
    let path = await pathOf(track.sender)
    for (let i = 0; i < 14 && !(path.heardBack && path.protocol); i++) {
      await sleep(500)
      path = await pathOf(track.sender)
    }
    return { ok: true as const, path, connectedMs }
  } catch (err) {
    return { ok: false as const, why: err instanceof Error ? err.message : String(err) }
  } finally {
    sound.stop()
    track?.stop()
    await room.disconnect().catch(() => {})
  }
}

/** `narrow`: in a column too narrow for the button beside the words at any width (the first-run page's card) */
export function VoiceCheck({ where = 'browser', narrow = false }: { where?: 'browser' | 'phone'; narrow?: boolean }) {
  const { t } = useTranslation()
  const [steps, setSteps] = useState<Step[] | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  // Set again on every mount: development's StrictMode mounts twice, and the first unmount would leave it false
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const id = useId()
  // How it ended, kept by the server 30 days for a support report (0.10.0, K9): the Creator's alone, so elsewhere (the
  // first-run page before setup is done) it's refused, and that's nothing to say. Past its limit (fix round 1) the page
  // says the report will show an older check
  const [unkept, setUnkept] = useState(false)
  const keep = (outcome: VoiceCheckOutcome) => {
    setUnkept(false)
    void api.put('/api/instance/host/voice-check', { outcome }).catch((err) => { if (err instanceof ApiError && err.status === 429 && alive.current) setUnkept(true) })
  }
  const run = async () => {
    // Made here, in the tap, before anything waits; closed when the check ends
    const ctx = new AudioContext()
    void ctx.resume().catch(() => {})
    setBusy(true)
    setError('')
    setOutcome(null)
    const s = START.map((x) => ({ ...x }))
    const set = (i: number, state: StepState, note: Note = '') => {
      s[i] = { ...s[i], state, note }
      if (alive.current) setSteps([...s])
    }
    setSteps([...s])
    try {
      const token = await api.post<VoiceTestToken>('/api/instance/host/voice-test-token')
      set(0, 'now')
      set(1, 'now')
      let signalled = false
      const a = await trySending(ctx, token.url, token.token, false, (ms) => { signalled = true; set(0, 'ok', { ms }) })
      if (!signalled) {
        set(0, 'bad', 'no-answer')
        for (const i of [1, 2, 3]) set(i, 'idle')
        if (alive.current) setOutcome({ kind: 'unreachable', why: a.ok ? '' : a.why })
        keep('unreachable')
        return
      }
      const straight = a.ok && a.path.protocol === 'udp' && a.path.type !== 'relay'
      const tcp = a.ok && !straight
      if (straight) set(1, 'ok', a.path.rtt !== null ? { rtt: a.path.rtt } : 'works')
      else set(1, 'bad', 'nothing-back')
      let heard = a.ok && a.path.heardBack && a.path.sent > 0
      let through: 'straight' | 'tcp' | 'turn' | null = heard ? (straight ? 'straight' : 'tcp') : null
      if (!token.turn) set(2, 'skip', 'not-set-up')
      else {
        set(2, 'now')
        // A moment for the room to see the first attempt leave (it takes one at a time)
        await sleep(500)
        const b = await trySending(ctx, token.url, token.token, true)
        if (b.ok && b.path.heardBack && b.path.sent > 0) {
          set(2, 'ok', { ms: b.connectedMs })
          if (!heard) { heard = true; through = 'turn' }
        } else set(2, 'bad', 'no-answer')
      }
      if (heard) set(3, 'ok', through === 'straight' ? 'clear' : through === 'tcp' ? 'over-tcp' : 'through-turn')
      else set(3, 'bad', 'nothing-back')
      if (!alive.current) return
      if (straight && heard) setOutcome({ kind: 'passed', ms: a.ok ? a.path.heardRtt ?? a.path.rtt : null })
      else if (heard) setOutcome({ kind: 'udp', udp: token.udp, turn: through === 'turn' || (tcp && token.turn) })
      else setOutcome({ kind: 'none', why: a.ok ? '' : a.why })
      keep(straight && heard ? 'passed' : heard ? (through === 'turn' ? 'turn-only' : 'udp-blocked') : 'nothing-back')
    } catch (err) {
      setSteps(null)
      setError(err instanceof ApiError ? err.message : t('The check couldn’t start. Try again.'))
    } finally {
      void ctx.close().catch(() => {})
      if (alive.current) setBusy(false)
    }
  }

  const label = busy ? t('Testing…') : steps ? t('Test again') : where === 'phone' ? t('Test from this phone') : t('Test from this browser')
  return (
    <div className="border-t border-line py-3">
      <div className={`flex flex-col gap-3 ${narrow ? '' : 'md:flex-row md:items-start md:gap-4'}`}>
        <span className="min-w-0 flex-1">
          <span id={id} className="block text-[15px] font-semibold">{where === 'phone' ? t('From this phone') : t('From this browser')}</span>
          <span className="block text-[13px] leading-snug text-muted">
            {where === 'phone'
              ? t('On mobile data, this tests what members outside your network get.')
              : t('Does what a member’s app does: connects, sends over UDP, falls back to TURN. Try a phone on mobile data too: from inside your own network a test can pass where outside fails.')}
          </span>
        </span>
        {/* aria-disabled, not disabled, while it runs: the keyboard stays on the button */}
        <button type="button" aria-describedby={id} aria-disabled={busy || undefined} onClick={() => { if (!busy) void run() }}
          className={`inline-flex h-11 w-full shrink-0 items-center justify-center rounded-pill px-4 text-sm font-semibold aria-disabled:cursor-wait aria-disabled:opacity-60 ${narrow ? '' : 'md:h-9 md:w-auto'} ${steps ? 'border border-edge text-ink hover:bg-hover' : 'bg-accent text-on-accent hover:opacity-90'}`}>
          {label}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
      {steps && (
        <ul aria-label={t('The voice check’s steps')} aria-live="polite" className="mt-3">
          {steps.map((st) => (
            <li key={st.label} className="flex min-h-9 items-center gap-3 text-sm">
              <StepDot state={st.state} />
              <span className={`flex-1 ${st.state === 'bad' ? 'font-semibold text-danger-ink' : st.state === 'idle' || st.state === 'skip' ? 'text-muted' : ''}`}>{t(st.label)}</span>
              <span className="text-[13px] text-muted">{st.state === 'now' ? t('testing…') : noteWords(st.note)}</span>
            </li>
          ))}
        </ul>
      )}
      {outcome && <OutcomeBox outcome={outcome} />}
      {outcome && unkept && <p className="mt-2 text-[13px] text-muted">{t('This check wasn’t kept for a support report: too many checks in the last hour. A report shows the last one kept.')}</p>}
    </div>
  )
}

function StepDot({ state }: { state: StepState }) {
  const { t } = useTranslation()
  if (state === 'now') return <span aria-label={t('Testing')} role="img" className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-accent/30 border-t-accent" />
  const cls = state === 'ok' ? 'bg-ok' : state === 'bad' ? 'bg-danger' : 'bg-track'
  const word = state === 'ok' ? t('Passed') : state === 'bad' ? t('Failed') : state === 'skip' ? t('Not tried') : t('Waiting')
  return <span role="img" aria-label={word} className={`h-3 w-3 shrink-0 rounded-full ${cls}`} />
}

const WARN = 'M12 3l9.5 17h-19zM12 10v4M12 17.5h.01'

/** What a check that didn't pass says after its bold first sentence: a message per case */
function udpWords(turn: boolean, udp: string | null) {
  const t = i18n.t.bind(i18n)
  if (turn) {
    return udp
      ? t('Calls from here fall back to TURN or TCP: they work, a little later and heavier. Open UDP {{ports}} on the router to this machine and in its firewall, then test again.', { ports: udp })
      : t('Calls from here fall back to TURN or TCP: they work, a little later and heavier. Open the UDP ports LiveKit uses on the router to this machine and in its firewall, then test again.')
  }
  return udp
    ? t('Calls from here fall back to TCP: they work, a little later and heavier. Open UDP {{ports}} on the router to this machine and in its firewall, then test again.', { ports: udp })
    : t('Calls from here fall back to TCP: they work, a little later and heavier. Open the UDP ports LiveKit uses on the router to this machine and in its firewall, then test again.')
}

function OutcomeBox({ outcome }: { outcome: Outcome }) {
  const { t } = useTranslation()
  if (outcome.kind === 'passed') {
    return <p role="status" className="mt-3 rounded-12 bg-ok/10 px-4 py-3 text-sm leading-normal">{outcome.ms !== null ? t('Voice works from here: straight to the machine over UDP, {{time}} there and back.', { time: msWords(outcome.ms) }) : t('Voice works from here: straight to the machine over UDP.')}</p>
  }
  // (a bold sentence, then the next beside it)
  const [title, text] = outcome.kind === 'udp'
    ? [t('UDP didn’t reach the machine.'), udpWords(outcome.turn, outcome.udp)]
    : outcome.kind === 'unreachable'
      ? [t('Voice didn’t answer this browser.'), t('Calls can’t start from here. Voice’s address must be reachable over HTTPS (the web server passes /livekit to it); Recent errors for the web server and LiveKit may say why.')]
      : [t('Voice answered, but no sound got through.'), t('Not over UDP, TCP or TURN. Open the voice ports on the router to this machine and in its firewall (docs/self-hosting/voice.md), then test again.')]
  return (
    <div role="status" className="mt-3 flex gap-3 rounded-12 bg-warn/15 px-4 py-3 text-sm leading-normal">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0"><path d={WARN} /></svg>
      <span><strong>{title}</strong> {text}</span>
    </div>
  )
}
