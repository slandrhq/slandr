import { useRef, useState } from 'react'
import { temporaryAddressIp, tk } from '@slandr/shared'
import { Trans, useTranslation } from 'react-i18next'
import { Navigate, useNavigate } from 'react-router-dom'
import { signUpEmail } from '../lib/auth-client'
import { api, ApiError } from '../lib/api'
import { useAuthStore, type AuthUser } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { inputClass, labelClass, primaryButton, secondaryButton } from '../components/ui/Modal'
import { Lockup } from '../components/brand/Logo'
import { VoiceCheck } from '../components/admin/VoiceCheck'
import { useDesktop } from '../lib/media'

const SETUP_STEPS = [tk('Instance'), tk('Your account'), tk('Done')]

/** /setup: first-run setup (1.1). Names the instance and creates the Creator. */
export default function Setup() {
  const { t } = useTranslation()
  const info = useInstanceStore((s) => s.info)
  const setInfo = useInstanceStore((s) => s.set)
  const signedIn = useAuthStore((s) => s.signedIn)
  const navigate = useNavigate()
  const desktop = useDesktop()
  const [step, setStep] = useState(0)
  const [setupCode, setSetupCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [checking, setChecking] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Set before the stores update: they re-render this page straight away,
  // before the step change lands.
  const finishedHere = useRef(false)

  // Already set up (and not by us, just now): nothing to do here.
  if (info?.setupComplete && !finishedHere.current) return <Navigate to="/" replace />

  const host = window.location.host
  // The instance is named for its domain, which the server knows (CLIENT_URL).
  const instanceName = info?.name ?? window.location.hostname

  // The code is checked here, so a typo shows before the account step.
  const checkCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setCodeError('')
    setChecking(true)
    try {
      await api.post('/api/instance/setup-code', { code: setupCode })
      setStep(1)
    } catch (err) {
      setCodeError(err instanceof ApiError ? err.message : t('Something went wrong. Try again.'))
    } finally {
      setChecking(false)
    }
  }
  const createAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await signUpEmail({ name: name.trim(), email, password, instanceName, setupCode })
      if (result.error) {
        setError(result.error.message ?? t('Could not create your account'))
      } else if (result.data?.user) {
        finishedHere.current = true
        signedIn(result.data.user as AuthUser)
        if (info) setInfo({ ...info, setupComplete: true })
        setStep(2)
      }
    } catch {
      setError(t('Something went wrong. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-sidebar p-4">
      <ol aria-label={t('Setup steps')} className="mb-7 flex flex-wrap items-center justify-center gap-2.5">
        {SETUP_STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-2.5" aria-current={i === step ? 'step' : undefined}>
            <span className={`flex h-7 w-7 items-center justify-center rounded-full text-[13px] font-semibold ${i <= step ? 'bg-accent text-on-accent' : 'bg-line text-muted'}`}>
              {i < step ? '✓' : i + 1}
            </span>
            <span className={`text-[13px] ${i === step ? 'font-bold text-ink' : 'font-medium text-muted'}`}>{t(label)}</span>
            {i < SETUP_STEPS.length - 1 && <span className="h-px w-8 bg-edge" aria-hidden="true" />}
          </li>
        ))}
      </ol>

      <div className="w-full max-w-[460px] rounded-20 border border-line bg-surface p-9 shadow-[0_20px_48px_rgba(35,33,29,.10)]">
        {step === 0 && (
          <form onSubmit={checkCode}>
            <div className="mb-7 text-center">
              <div className="mb-4 flex justify-center"><Lockup height={46} /></div>
              <h1 className="mb-1.5 font-display text-[26px] font-semibold tracking-tight">{t('Welcome to Slandr')}</h1>
              <p className="text-sm text-muted">{t("Let's set up your instance. This only happens once.")}</p>
            </div>
            <div className="mb-4">
              <label htmlFor="setup-code" className={labelClass}>{t('Setup code')}</label>
              <input id="setup-code" className={`${inputClass} font-mono uppercase tracking-wider`} maxLength={32} placeholder="XXXX-XXXX-XXXX"
                autoComplete="off" spellCheck={false} aria-invalid={!!codeError} aria-describedby="setup-code-hint"
                value={setupCode} onChange={(e) => { setSetupCode(e.target.value); setCodeError('') }} required />
              {codeError
                ? <p id="setup-code-hint" role="alert" className="mt-1.5 text-[13px] text-danger">{codeError}</p>
                : <>
                  {/* (0103-first-hour-2 S3) The field's description is the one sentence everyone needs; the installer's part folds away */}
                  <p id="setup-code-hint" className="mt-1.5 text-[13px] text-muted">{t('Ask the person who installed Slandr for this code.')}</p>
                  <details className="mt-1 text-[13px] text-muted">
                    <summary className="cursor-pointer py-0.5 font-semibold text-accent">{t('If you installed Slandr')}</summary>
                    <p className="mt-1"><Trans t={t}>In the server’s log when Slandr starts (“First-run setup code”). On a machine set up from the guide, <code className="rounded bg-hover px-1">deploy/setup.sh</code> showed it, and <code className="rounded bg-hover px-1">deploy/slandr setup-code</code> prints it again.</Trans></p>
                  </details>
                </>}
            </div>
            <div className="mb-7">
              <span className={labelClass}>{t('Address')}</span>
              <div className="flex h-12 items-center rounded-10 border border-edge bg-sidebar px-4 text-[15px] text-muted">{host}</div>
              <p className="mt-1.5 text-[13px] text-muted">{t('Detected from where this instance is running. Its domain is also its name, shown to members throughout the app.')}</p>
              {temporaryAddressIp(window.location.hostname) && (
                <p className="mt-1.5 text-[13px] text-muted">{t('This is a temporary address made from the machine’s IP. Set up here; once your domain points at the machine, Control panel → Health moves Slandr to it.')}</p>
              )}
            </div>
            <button type="submit" disabled={checking} className={`${primaryButton} w-full rounded-10`}>{checking ? t('Checking…') : t('Continue')}</button>
          </form>
        )}

        {step === 1 && (
          <form onSubmit={createAccount}>
            <h1 className="mb-1 font-display text-[26px] font-semibold tracking-tight">{t('Create your account')}</h1>
            <p className="mb-6 text-sm text-muted">{t("You'll be the Creator of {{instance}}: full control, always.", { instance: instanceName })}</p>
            <div className="mb-4">
              <label htmlFor="name" className={labelClass}>{t('Display name')}</label>
              <input id="name" autoComplete="name" className={inputClass} minLength={2} maxLength={64}
                value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="mb-4">
              <label htmlFor="email" className={labelClass}>{t('Email')}</label>
              <input id="email" type="email" autoComplete="email" placeholder={t('you@example.com')} className={inputClass}
                value={email} onChange={(e) => setEmail(e.target.value)} required />
              <p className="mt-1.5 text-[13px] text-muted">{t("You'll sign in with this.")}</p>
            </div>
            <div className="mb-7">
              <label htmlFor="password" className={labelClass}>{t('Password')}</label>
              <input id="password" type="password" autoComplete="new-password" className={inputClass} minLength={8} maxLength={128}
                value={password} onChange={(e) => setPassword(e.target.value)} required />
              <p className="mt-1.5 text-[13px] text-muted">{t('8 to 128 characters.')}</p>
            </div>
            {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
            <div className="flex gap-2.5">
              <button type="button" className={`${secondaryButton} rounded-10`} onClick={() => setStep(0)}>{t('Back')}</button>
              <button type="submit" disabled={busy} className={`${primaryButton} flex-1 rounded-10`}>
                {busy ? t('Creating account…') : t('Create account')}
              </button>
            </div>
          </form>
        )}

        {step === 2 && (
          <div className="text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft text-accent">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
            </div>
            <h1 className="mb-1.5 font-display text-[26px] font-semibold tracking-tight">{t('{{instance}} is live', { instance: instanceName })}</h1>
            <p className="mb-6 text-sm text-muted">{t("You're signed in as the Creator. Invite people or create your first server whenever you're ready: on a server you make, you'll be its Principal, the server's owner.")}</p>
            {/* The voice check (0.9.18), now that there's a Creator to ask for its token: voice ports that don't reach
                the machine are a new instance's commonest fault, and nothing on the machine can see it from outside */}
            {info?.voiceEnabled && (
              <section aria-labelledby="setup-voice" className="mb-6 text-left">
                <h2 id="setup-voice" className="font-display text-[19px] font-semibold">{t('Voice calls')}</h2>
                <p className="mb-1 mt-0.5 text-[13px] leading-snug text-muted">{t("Check that calls reach this machine before anyone joins one. It's in Control panel → Health too.")}</p>
                <VoiceCheck where={desktop ? 'browser' : 'phone'} narrow />
              </section>
            )}
            {/* The sign-up check (0.10.0 k4c3, board A4.2): setup turned the built-in one on (lib/instance.ts's claimSetup) */}
            <p className="mb-6 text-[13px] leading-snug text-muted">{t('New accounts here pass a quick check, done on their own device, that a person is signing up. Control panel → Access.')}</p>
            <button className={`${primaryButton} mb-2.5 w-full rounded-10`} onClick={() => navigate('/', { replace: true, state: { dialog: 'create' } })}>
              {t('Create your first server')}
            </button>
            <button className={`${secondaryButton} w-full rounded-10`} onClick={() => navigate('/', { replace: true })}>{t('Skip for now')}</button>
          </div>
        )}
      </div>
    </div>
  )
}
