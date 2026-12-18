import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useInstanceStore } from '../../stores/instanceStore'
import { Cancelled, encodeAnswer, fetchChallenge, solve, staleAt, type CheckPurpose } from '../../lib/signUpCheck/solve'
import { RESET, framePage, providerSiteKey, readFrameMessage, shownCheck, type ShownCheck } from '../../lib/signUpCheck/provider'

/**
 * The sign-up check on a form (0.10.0 k4c3, board A1–A3): Register, an invite's Create an account and both Forgot
 * password forms. It starts on the form's first focus (start), so it's nearly always done before the typing is; the
 * form sends through it (send), which waits for an answer still being found and hands each request its own. Nothing
 * to press: a refused answer is found again once, quietly, and sent again; a second refusal in a row, or no challenge
 * at all, shows Try again in the row.
 *
 * - idle: not started (no row). working, done, failed: the row's states. off: the instance asks no check now (the
 *   challenge route answered 404: it was turned off while the form was open), so the form sends without one.
 *
 * With hCaptcha (0.10.0 k4d) the row is the provider's widget, in a sandboxed frame (lib/signUpCheck/provider.ts):
 * working is the widget waiting for the person, done a token held, failed the widget or its script not loading. A
 * token is spent by one request; a refused one, or one sent with a request that didn't go through, starts the widget
 * over, and the person ticks it again (a refusal's words show in the form's error line).
 */
export type CheckPhase = 'idle' | 'working' | 'done' | 'failed' | 'off'
/** What take() gives: an answer, null to send without one (no check asked), or false when none could be had */
export type TakenAnswer = string | null | false

export function useSignUpCheck(purpose: CheckPurpose) {
  const kind = useInstanceStore((s) => shownCheck(s.info))
  const siteKey = useInstanceStore((s) => providerSiteKey(s.info))
  const asked = kind !== null
  const [phase, setPhase] = useState<CheckPhase>('idle')
  // The provider's frame: mounted anew for each Try again, its size as it reports it, and whether a challenge is open
  const [frame, setFrame] = useState({ key: 0, width: 0, height: 0, open: false })
  const st = useRef({
    phase: 'idle' as CheckPhase,
    // The answer found and not yet sent, and when it's too old to send
    held: null as { answer: string; staleAt: number } | null,
    pending: null as Promise<void> | null,
    ac: null as AbortController | null,
    refusals: 0,
    asked,
    kind: kind as ShownCheck,
    // The provider's frame, and the takers waiting for its next token
    el: null as HTMLIFrameElement | null,
    waiting: [] as (() => void)[],
    // Whether the frame's widget said it's ready, and the timer that gives up on it (a frame its policy refused, or a
    // script that hangs, says nothing at all)
    ready: false,
    readyTimer: null as ReturnType<typeof setTimeout> | null,
    // The form was focused: a start waits for the instance's answer, if it hasn't come yet
    wanted: false,
  })
  st.current.asked = asked
  st.current.kind = kind
  const to = useCallback((p: CheckPhase) => { st.current.phase = p; setPhase(p) }, [])
  const wake = useCallback(() => { const w = st.current.waiting.splice(0); for (const f of w) f() }, [])
  // A taker waiting for the provider's tick looks again when the instance's answer changes kind (read round 1, N7: it
  // waited for a tick that would never come, the button busy)
  useEffect(() => { wake() }, [kind, wake])
  /** The provider's widget starts over: its token was spent or refused */
  const resetWidget = useCallback(() => {
    const s = st.current
    s.held = null
    // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration (the frame is sandboxed without allow-same-origin, so its origin is "null" and can't be named; RESET is a fixed message with nothing in it)
    s.el?.contentWindow?.postMessage(RESET, '*')
    if (s.phase === 'done') to('working')
  }, [to])

  // Find an answer: a new challenge, then its number. A newer run calls off the one before. (With a provider: show its
  // widget, a new one when it failed, and wait for the person.)
  const run = useCallback(() => {
    const s = st.current
    if (s.kind === 'hcaptcha') {
      s.held = null
      if (s.phase === 'failed') setFrame((f) => ({ ...f, key: f.key + 1, open: false }))
      to('working')
      s.pending = null
      return Promise.resolve()
    }
    s.ac?.abort()
    const ac = new AbortController()
    s.ac = ac
    s.held = null
    to('working')
    const p = (async () => {
      try {
        const at = Date.now()
        const c = await fetchChallenge(purpose)
        if (ac.signal.aborted) return
        if (!c) return to('off')
        const n = await solve(c, ac.signal)
        if (ac.signal.aborted) return
        s.held = { answer: encodeAnswer(c, n), staleAt: staleAt(c, at) }
        to('done')
      } catch (err) {
        if (err instanceof Cancelled || ac.signal.aborted) return
        to('failed')
      }
    })()
    s.pending = p
    return p
  }, [purpose, to])

  useEffect(() => () => st.current.ac?.abort(), [])

  // The provider's frame speaks only through messages from its own window (its origin is "null": sandboxed)
  useEffect(() => {
    if (kind !== 'hcaptcha') return
    const on = (e: MessageEvent) => {
      const s = st.current
      if (!s.el || e.source !== s.el.contentWindow) return
      const m = readFrameMessage(e.data)
      if (!m) return
      if (m.type === 'ready') { s.ready = true; if (s.readyTimer) clearTimeout(s.readyTimer) }
      else if (m.type === 'token') { s.held = { answer: m.token, staleAt: Date.now() + PROVIDER_TOKEN_MS }; to('done'); wake() }
      else if (m.type === 'expired') { s.held = null; if (s.phase === 'done') to('working') }
      else if (m.type === 'error') { s.held = null; to('failed'); wake() }
      else if (m.type === 'size') setFrame((f) => (f.width === m.width && f.height === m.height ? f : { ...f, width: m.width, height: m.height }))
      else if (m.type === 'open' || m.type === 'close') setFrame((f) => ({ ...f, open: m.type === 'open' }))
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [kind, to, wake])
  const frameRef = useCallback((el: HTMLIFrameElement | null) => {
    const s = st.current
    s.el = el
    if (s.readyTimer) clearTimeout(s.readyTimer)
    s.readyTimer = null
    if (!el) return
    s.ready = false
    s.readyTimer = setTimeout(() => { if (!st.current.ready && st.current.el === el) { st.current.held = null; to('failed'); wake() } }, FRAME_READY_MS)
  }, [to, wake])

  /** The form's first focus (or a server invite's Create an account chosen): start finding an answer, now or as soon as
   * the instance's answer says it asks one (Forgot password draws its form before that answer comes) */
  const start = useCallback(() => {
    const s = st.current
    s.wanted = true
    if (s.asked && s.phase === 'idle') void run()
  }, [run])
  useEffect(() => { if (asked && st.current.wanted && st.current.phase === 'idle') void run() }, [asked, run])

  /** An answer for one request, spent as it's handed out; waits for one being found, or finds one if none is held */
  const take = useCallback(async (): Promise<TakenAnswer> => {
    const s = st.current
    for (;;) {
      if (!s.asked || s.phase === 'off') return null
      if (s.held && Date.now() >= s.held.staleAt) s.held = null
      if (s.kind !== 'hcaptcha') break
      // the person's tick: the one held, or the next one (the button waits, as it waits for Built in's answer)
      if (s.phase === 'idle') void run()
      while (!s.held && (s.phase as CheckPhase) !== 'failed' && s.kind === 'hcaptcha') await new Promise<void>((r) => s.waiting.push(r))
      const held = s.held as { answer: string } | null
      s.held = null
      if (held) return held.answer
      // (the instance's answer changed kind while it waited, to Built in or Off: an answer of that kind, or none)
      if ((s.kind as ShownCheck) === 'hcaptcha') return false
    }
    if (!s.held) {
      if (s.phase !== 'working' || !s.pending) void run()
      // (whatever solve is current once this one ends: a newer one may have replaced it)
      let p: Promise<void> | null
      do { p = s.pending; await p } while (p !== s.pending)
    }
    if ((s.phase as CheckPhase) === 'off') return null
    const held = s.held
    s.held = null
    return held ? held.answer : false
  }, [run])

  /**
   * The server refused (400 SIGN_UP_CHECK). 'again': send once more, with an answer take() finds. 'failed': a second
   * refusal in a row, and the row shows Try again. 'say': no answer was sent and the instance still asks none, so the
   * form shows the server's words. Sent without one (the check turned on, or back on, while the form was open): the
   * instance's answer is read again first.
   */
  const refused = useCallback(async (sent: boolean): Promise<'again' | 'failed' | 'say'> => {
    const s = st.current
    if (!sent) {
      await useInstanceStore.getState().refresh().catch(() => {})
      s.kind = shownCheck(useInstanceStore.getState().info)
      s.asked = s.kind !== null
      if (!s.asked) { s.refusals = 0; return 'say' }
      if (s.phase === 'off') to('idle')
    }
    // (a provider's token refused: the widget starts over and the form says the server's words, since only the person
    // can tick it again; waiting quietly for that left the button busy with nothing said)
    if (s.kind === 'hcaptcha') { resetWidget(); s.refusals = 0; return 'say' }
    if (++s.refusals < 2) return 'again'
    s.refusals = 0
    s.ac?.abort()
    s.held = null
    to('failed')
    return 'failed'
  }, [to, resetWidget])

  /** The server answered otherwise. Not done (a taken email): an answer is found for the next try, quietly */
  const answered = useCallback((ok: boolean) => {
    const s = st.current
    s.refusals = 0
    // (a provider's token is spent whatever the answer: the widget starts over, so a form that stays never sits ticked
    // with nothing held)
    if (s.kind === 'hcaptcha') { resetWidget(); return }
    if (!ok && s.asked && s.phase !== 'off' && !s.held && s.phase !== 'working') void run()
  }, [run, resetWidget])

  /** Try again, in the row */
  const retry = useCallback(() => { st.current.refusals = 0; void run() }, [run])

  /**
   * Send a form's request with an answer: `request(answer)` (null: send none), and `outcome` says how the server took
   * it. A refused answer is found again and sent once more. Null when no answer could be had, or after the second
   * refusal: the row says so and the form adds nothing.
   */
  const send = useCallback(async <R,>(request: (answer: string | null) => Promise<R>, outcome: (r: R) => 'ok' | 'refused' | 'error'): Promise<R | null> => {
    for (;;) {
      const answer = await take()
      if (answer === false) return null
      let r: R
      try { r = await request(answer) } catch (err) { answered(false); throw err }
      const o = outcome(r)
      if (o === 'refused') {
        const next = await refused(answer !== null)
        if (next === 'again') continue
        return next === 'failed' ? null : r
      }
      answered(o === 'ok')
      return r
    }
  }, [take, refused, answered])

  return { asked, kind, siteKey, phase, start, send, retry, frame, frameRef }
}
/** How long a provider's token is sent at most (hCaptcha's last 120 seconds) */
const PROVIDER_TOKEN_MS = 100_000
/** How long the frame has to say its widget is ready before the row says it couldn't be reached */
const FRAME_READY_MS = 20_000
export type SignUpCheck = ReturnType<typeof useSignUpCheck>

/** Whether an error from the server is the check's own refusal */
export const isCheckRefusal = (err: { code?: unknown } | null | undefined) => err?.code === 'SIGN_UP_CHECK'

const CHECK = 'M5 13l4 4L19 7'

/**
 * The row: one line, 32 px tall in every state, so Done and Failed move nothing below. Working and Done are said once
 * each, politely (a quiet solve again changes the line, not what's announced); a failure is said at once, with Try again
 * as the next Tab stop after the last field. Before it starts it takes no room, but its live region is already there,
 * so the first state is announced.
 */
export function SignUpCheckRow({ check }: { check: SignUpCheck }) {
  if (check.kind === 'hcaptcha' && check.siteKey) return <ProviderRow check={check} siteKey={check.siteKey} />
  return <BuiltInRow check={check} />
}

function BuiltInRow({ check }: { check: SignUpCheck }) {
  const { t } = useTranslation()
  const { phase } = check
  const shown = check.asked && (phase === 'working' || phase === 'done' || phase === 'failed')
  // What the live region says: Working the first time, then Done, and nothing more until a failure starts it over
  const said = useRef<'working' | 'done' | null>(null)
  if (phase === 'failed') said.current = null
  else if (shown && phase === 'working' && said.current === null) said.current = 'working'
  else if (shown && phase === 'done' && said.current !== 'done') said.current = 'done'
  const working = t('Making sure you’re a person…')
  const done = t('Done. You’re a person.')
  return (
    <div data-sign-up-check={check.asked ? phase : 'off'} className={shown ? `flex min-h-8 items-center gap-2 text-[13px] leading-snug ${phase === 'failed' ? 'text-danger' : 'text-muted'}` : 'sr-only'}>
      <span aria-live="polite" className="sr-only">{shown && phase !== 'failed' ? (said.current === 'done' ? done : said.current === 'working' ? working : '') : ''}</span>
      {shown && phase === 'working' && <><span aria-hidden="true" className="check-mark" /><span aria-hidden="true">{working}</span></>}
      {shown && phase === 'done' && (
        <>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-ok"><path d={CHECK} /></svg>
          <span aria-hidden="true">{done}</span>
        </>
      )}
      {shown && phase === 'failed' && (
        <>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="shrink-0"><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4.5M12 17.5h.01" /></svg>
          <span role="alert" className="min-w-0 flex-1">{t('That check didn’t work.')}</span>
          <button type="button" onClick={check.retry}
            className="relative h-8 shrink-0 rounded-pill border border-edge px-3 text-[13px] font-semibold text-ink before:absolute before:-inset-x-px before:-inset-y-[7px] before:content-[''] hover:bg-hover md:before:hidden">
            {t('Try again')}
          </button>
        </>
      )}
    </div>
  )
}

/** The widget's own size before it says otherwise (hCaptcha's normal size), and how tall the frame grows for a challenge */
const WIDGET = { width: 303, height: 78 }
const CHALLENGE_HEIGHT = 620

/**
 * The provider's widget in the row's place (board B-2), in its frame: shown from the form's first focus, at its own size,
 * in the app's light or dark (not the system's), growing to the row's width and a challenge's height while one is open.
 * When it can't load: the "couldn't be reached" words with Try again, which loads it anew. It never outlives the form:
 * the frame, and the provider's script with it, goes when the form does.
 */
function ProviderRow({ check, siteKey }: { check: SignUpCheck; siteKey: string }) {
  const { t, i18n } = useTranslation()
  const { phase, frame } = check
  const shown = phase === 'working' || phase === 'done'
  const theme = document.documentElement.dataset.ownKind === 'dark' ? 'dark' : 'light'
  const width = frame.open ? '100%' : `${Math.max(frame.width, WIDGET.width)}px`
  const height = frame.open ? Math.max(frame.height, CHALLENGE_HEIGHT) : Math.max(frame.height, WIDGET.height)
  return (
    <div data-sign-up-check={phase} data-provider="hcaptcha" className={phase === 'idle' || phase === 'off' ? 'sr-only' : 'max-w-full'}>
      {shown && (
        <iframe
          key={frame.key}
          ref={check.frameRef}
          title={t('Sign-up check (hCaptcha)')}
          src={framePage(siteKey, theme, i18n.language || 'en')}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="strict-origin-when-cross-origin"
          style={{ width, height, colorScheme: theme }}
          className="block max-w-full border-0"
        />
      )}
      {phase === 'failed' && (
        <div className="flex min-h-8 items-center gap-2 text-[13px] leading-snug text-danger">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="shrink-0"><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4.5M12 17.5h.01" /></svg>
          <span role="alert" className="min-w-0 flex-1">{t('The sign-up check couldn’t be reached. Try again in a minute.')}</span>
          <button type="button" onClick={check.retry}
            className="relative h-8 shrink-0 rounded-pill border border-edge px-3 text-[13px] font-semibold text-ink before:absolute before:-inset-x-px before:-inset-y-[7px] before:content-[''] hover:bg-hover md:before:hidden">
            {t('Try again')}
          </button>
        </div>
      )}
    </div>
  )
}
