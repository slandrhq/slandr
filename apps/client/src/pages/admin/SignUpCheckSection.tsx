import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { tk, type InstanceInfo } from '@slandr/shared'
import { radioKeys, ChoiceDot, choiceGroup, choiceOption } from '../../components/ui/Choice'
import { inputClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { api, ApiError } from '../../lib/api'
import { shortDateTime } from '../../lib/clock'
import { desktop } from '../../lib/desktop'
import { useInstanceStore } from '../../stores/instanceStore'

/** What GET /api/instance/sign-up-check says (0.10.0 k4d): never the secret, only whether one is kept */
export interface SignUpCheckState {
  // Whether hCaptcha is offered in this version at all (k4d-hide: not in 0.10.0; allowed is then null). Missing from a
  // server older than k4d-hide, which offered it.
  offered?: boolean
  allowed: 'hcaptcha' | null
  chosen: string
  asking: 'off' | 'altcha' | 'hcaptcha'
  siteKey: string | null
  secretSet: boolean
  testKeys: boolean
  keysRefusedAt: string | null
}
type Choice = 'off' | 'altcha' | 'hcaptcha'
const DOCS = 'https://docs.slandr.dev/admins/sign-up-check'

/**
 * Whether this instance's web server serves the frame page hCaptcha's widget runs in (k4d read round 1, N6): the server
 * can allow hCaptcha (its deploy/.env line) while the web container wasn't given the line, and then every sign-up waits
 * 20 s for a widget that can't load. Asked of the page's own origin, the web container: a 200 under the frame page's own
 * policy (sandboxed, naming hCaptcha). Vite's dev server sends no policies, so there only the 200 is asked. Not in the
 * desktop app, whose copy serves its own frame page: there's no web container to ask.
 */
async function framePageServed(): Promise<boolean | null> {
  if (desktop) return null
  try {
    const res = await fetch('/sign-up-check.html', { cache: 'no-store', credentials: 'omit' })
    const policy = res.headers.get('content-security-policy') ?? ''
    return res.ok && (import.meta.env.DEV || (/^sandbox\b/.test(policy) && policy.includes('hcaptcha.com')))
  } catch {
    return null
  }
}

const BUILT_IN: { id: 'off' | 'altcha'; label: string; hint: string }[] = [
  { id: 'off', label: tk('Off'), hint: tk('Nothing is asked: a script can make accounts as fast as the limits allow.') },
  { id: 'altcha', label: tk('Built in'), hint: tk('Each person’s device does a moment of work. Runs on this instance; nothing loads from anywhere else.') },
]

/**
 * Access's Sign-up check section (0.10.0 k4c4, board A5; k4d, board B-1): Off, Built in, and hCaptcha while deploy/.env
 * allows it (SIGN_UP_CHECK_PROVIDER), with this instance's own keys. Otherwise a line on how to allow it. While the
 * server says hCaptcha isn't offered in this version (k4d-hide, @slandr/shared's HCAPTCHA_OFFERED), Off and Built in
 * alone, no line on allowing it, and an instance that chose it told it asks Built in. The secret is
 * never shown back: "Saved", with Replace. hCaptcha can't confirm a secret before a sign-up uses it, so a wrong one shows
 * here (and in Health's Recent errors) after the first sign-up it refuses.
 */
export function SignUpCheckSection({ instance, saving, saveSettings, onState }: { instance: InstanceInfo | null; saving: boolean; saveSettings: (c: { signUpCheck: 'off' | 'altcha' }) => Promise<void>; onState?: (state: SignUpCheckState | null) => void }) {
  const { t } = useTranslation('admin')
  const setInstance = useInstanceStore((s) => s.set)
  const [state, setState] = useState<SignUpCheckState | null>(null)
  // The keys' form: open when hCaptcha is picked without keys, or for Replace
  const [editing, setEditing] = useState(false)
  const [siteKey, setSiteKey] = useState('')
  const [secret, setSecret] = useState('')
  const [checking, setChecking] = useState(false)
  const [refusal, setRefusal] = useState('')

  const load = useCallback(() => {
    api.get<SignUpCheckState>('/api/instance/sign-up-check').then(setState).catch(() => setState(null))
  }, [])
  useEffect(load, [load, instance?.signUpCheck?.kind])
  useEffect(() => { onState?.(state) }, [state, onState])
  // The web container's frame page, asked while hCaptcha is allowed: false when it's missing or lacks its policy. Asked
  // again whenever Access gets focus back (read round 2, N2), so an Admin who fixes the web container in a terminal
  // sees the line go without a reload.
  const [frameServed, setFrameServed] = useState<boolean | null>(null)
  const [frameAsk, setFrameAsk] = useState(0)
  const allowedNow = state?.allowed === 'hcaptcha'
  useEffect(() => {
    if (!allowedNow) return
    const again = () => { if (document.visibilityState === 'visible') setFrameAsk((n) => n + 1) }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again) }
  }, [allowedNow])
  useEffect(() => {
    if (!allowedNow) { setFrameServed(null); return }
    let gone = false
    void framePageServed().then((ok) => { if (!gone) setFrameServed(ok) })
    return () => { gone = true }
  }, [allowedNow, frameAsk])
  const frameMissing = frameServed === false

  const asking: Choice = instance?.signUpCheck?.kind === 'hcaptcha' ? 'hcaptcha' : instance?.signUpCheck?.kind === 'altcha' ? 'altcha' : 'off'
  const allowed = state?.allowed === 'hcaptcha'
  const chosen: Choice = editing ? 'hcaptcha' : asking
  const hasKeys = !!(state?.siteKey && state.secretSet)
  // Chosen, and no longer allowed (the line taken out of deploy/.env, or hCaptcha not offered in this version): Built in
  // is what's asked (board B-1.4)
  const fellBack = state?.chosen === 'hcaptcha' && asking === 'altcha' && !allowed
  const offered = state?.offered !== false

  const saveKeys = async (keepSecret: boolean) => {
    setChecking(true)
    setRefusal('')
    try {
      const { instance: next } = await api.put<{ instance: InstanceInfo }>('/api/instance/sign-up-check', { provider: 'hcaptcha', siteKey: (keepSecret ? state?.siteKey : siteKey) ?? '', secret: keepSecret ? null : secret })
      setInstance(next)
      setEditing(false)
      setSecret('')
      load()
    } catch (err) {
      setRefusal(err instanceof ApiError ? err.message : t('Could not save.'))
    } finally {
      setChecking(false)
    }
  }
  const choose = (c: Choice) => {
    if (c === chosen) return
    setRefusal('')
    if (c === 'hcaptcha') {
      if (frameMissing) return
      if (hasKeys) void saveKeys(true)
      else { setSiteKey(state?.siteKey ?? ''); setEditing(true) }
      return
    }
    setEditing(false)
    void saveSettings({ signUpCheck: c })
  }
  const options: { id: Choice; label: string }[] = [...BUILT_IN, ...(allowed ? [{ id: 'hcaptcha' as const, label: tk('hCaptcha') }] : [])]
  const hint = BUILT_IN.find((k) => k.id === chosen)?.hint
  const busy = saving || checking || !instance
  const about = t('Our sign-up and password reset pages use hCaptcha to check you’re a person. hCaptcha sees your address, your browser’s details and how you move on the page, under its own privacy policy.')

  return (
    <section className="border-b border-line py-5">
      <h2 id="check-heading" className="text-base font-semibold">{t('Sign-up check')}</h2>
      <p className="mt-0.5 max-w-[560px] text-sm text-muted">{t('Asked when someone creates an account, with an invite or without, and when someone asks for a password reset. Signing in, and signing up with Google, Discord, GitHub or this instance’s own sign-in, skip it.')}</p>
      <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="check-heading" className={`mt-3 max-w-[560px] ${choiceGroup}`}>
        {options.map((k) => (
          <button type="button" key={k.id} role="radio" aria-checked={chosen === k.id} disabled={busy}
            onClick={() => choose(k.id)}
            className={`${choiceOption(chosen === k.id)} disabled:cursor-not-allowed disabled:opacity-60 md:flex-1 md:px-3`}>
            <ChoiceDot on={chosen === k.id} />{t(k.label)}
          </button>
        ))}
      </div>
      {hint && <p className="mt-1.5 max-w-[560px] text-[13px] text-muted">{t(hint)}</p>}
      {fellBack && <p data-check-note="fallback" className="mt-1.5 max-w-[560px] text-[13px] text-danger-ink">{offered ? t('Using the built-in check: deploy/.env no longer allows hCaptcha.') : t('Using the built-in check: hCaptcha isn’t available in this version of Slandr. Its keys are kept.')}</p>}
      {allowed && frameMissing && (
        <p data-check-note="frame-missing" role="alert" className="mt-1.5 max-w-[560px] text-[13px] text-danger-ink">
          <Trans t={t}>This instance’s web container doesn’t serve hCaptcha’s frame page, so the widget can’t load where people sign up. Give the web container SIGN_UP_CHECK_PROVIDER=hcaptcha as well as the server, and apply the line to both (on a deploy/ install, <span className="whitespace-nowrap">deploy/update.sh --no-pull</span>). <a href={`${DOCS}#hcaptcha`} target="_blank" rel="noreferrer" className="font-semibold text-accent">How</a></Trans>
        </p>
      )}
      {state && offered && !allowed && !fellBack && (
        <p data-check-note="how" className="mt-1.5 max-w-[560px] text-[13px] text-muted">
          <Trans t={t}>hCaptcha can be offered here once deploy/.env allows it. <a href={`${DOCS}#hcaptcha`} target="_blank" rel="noreferrer" className="font-semibold text-accent">How</a></Trans>
        </p>
      )}

      {allowed && chosen === 'hcaptcha' && (
        <div data-check-keys className="mt-3 max-w-[560px] space-y-3">
          {(editing || !hasKeys) ? (
            <form onSubmit={(e) => { e.preventDefault(); void saveKeys(false) }} className="space-y-3">
              <label className="block">
                <span className="text-sm font-semibold">{t('Site key')}</span>
                <input className={`${inputClass} mt-1 font-mono`} value={siteKey} onChange={(e) => setSiteKey(e.target.value)} spellCheck={false} autoComplete="off" required disabled={checking} />
              </label>
              <label className="block">
                <span className="text-sm font-semibold">{t('Secret key')}</span>
                <input type="password" className={`${inputClass} mt-1 font-mono`} value={secret} onChange={(e) => setSecret(e.target.value)} spellCheck={false} autoComplete="new-password" required disabled={checking} />
                <span className="mt-1 block text-[13px] text-muted">{t('hCaptcha can only check a secret key when a sign-up uses it. If it’s wrong, the first sign-up is refused and this section says so.')}</span>
              </label>
              {refusal && <p role="alert" className="text-[13px] text-danger-ink">{refusal}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={primaryButton} disabled={checking || frameMissing || !siteKey.trim() || !secret.trim()}>{checking ? t('Checking with hCaptcha…') : t('Save')}</button>
                <button type="button" className={secondaryButton} disabled={checking} onClick={() => { setEditing(false); setRefusal(''); setSecret('') }}>{t('Cancel')}</button>
              </div>
            </form>
          ) : (
            <dl className="space-y-1 text-sm">
              <div className="flex flex-wrap gap-x-2"><dt className="font-semibold">{t('Site key')}</dt><dd className="font-mono text-muted">{state?.siteKey}</dd></div>
              <div className="flex flex-wrap items-center gap-x-2">
                <dt className="font-semibold">{t('Secret key')}</dt><dd className="text-muted">{t('Saved')}</dd>
                <dd><button type="button" className="font-semibold text-accent" disabled={busy} onClick={() => { setSiteKey(state?.siteKey ?? ''); setSecret(''); setEditing(true) }}>{t('Replace')}</button></dd>
              </div>
            </dl>
          )}
          {state?.testKeys && !editing && <p data-check-note="test-keys" className="text-[13px] text-danger-ink">{t('These are hCaptcha’s published test keys: every sign-up passes the check. Replace them with your own.')}</p>}
          {state?.keysRefusedAt && !editing && (
            <p data-check-note="keys-refused" role="alert" className="text-[13px] text-danger-ink">
              {t('hCaptcha refused these keys at a sign-up on {{date}}, so sign-ups and reset requests are refused until they’re replaced.', { date: shortDateTime(state.keysRefusedAt) })}
            </p>
          )}
          {asking === 'hcaptcha' && !editing && (
            <div data-check-note="about" className="space-y-1 text-[13px] text-muted">
              <p>{t('The sign-up and Forgot password pages load hCaptcha from hCaptcha’s servers. Add a line about it to About {{instance}}:', { instance: instance?.name ?? '' })}</p>
              <p className="select-all rounded border border-line bg-panel px-2 py-1.5 text-ink">{about}</p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
