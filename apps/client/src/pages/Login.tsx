import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { SignInProvider } from '@slandr/shared'
import { authClient, authWords, signInWith } from '../lib/auth-client'
import { useAuthStore, type AuthUser } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { AuthCard, nextPath } from '../components/ui/AuthCard'
import { WhoRuns } from '../components/ui/WhoRuns'
import { OrDivider, ProviderButtons } from '../components/ui/ProviderButtons'
import { TwoFactorStep } from '../components/auth/TwoFactorStep'
import { inputClass, labelClass, primaryButton, secondaryButton } from '../components/ui/Modal'
import { desktop } from '../lib/desktop'

/** Sign in (1.3, 1.6): email and password, then a code with 2FA (1.7), or another account. */
export default function Login() {
  const { t } = useTranslation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  // Refused for too many wrong passwords (0.10.0): the way in meanwhile, beside the words
  const [lockedOut, setLockedOut] = useState(false)
  const [loading, setLoading] = useState(false)
  const [needsCode, setNeedsCode] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const signedIn = useAuthStore((s) => s.signedIn)
  // Sent here because the session ended somewhere else (authStore's sessionEnded)
  const ended = useAuthStore((s) => s.endedElsewhere)
  // This browser's sign-out couldn't reach the server (0.10.0 K8): said here, with Try again, until it does
  const unreached = useAuthStore((s) => s.signOutUnreached)
  const [retrying, setRetrying] = useState(false)
  const instance = useInstanceStore((s) => s.info)
  const providers = instance?.signInProviders ?? []
  // Forgot? keeps where they were going (0103-first-hour: from an invite, back to it), by nextPath's rule
  const forgot = nextPath(location.search) === '/' ? '/forgot-password' : `/forgot-password?next=${encodeURIComponent(nextPath(location.search))}`

  const done = (user: AuthUser) => {
    signedIn(user)
    navigate(nextPath(location.search), { replace: true })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLockedOut(false)
    setLoading(true)
    try {
      const result = await authClient.signIn.email({ email, password })
      if (result.error) {
        setError(result.error.message ?? t('Sign in failed'))
        setLockedOut((result.error as { code?: string }).code === 'TOO_MANY_PASSWORDS')
      } else if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
        setNeedsCode(true)
      } else if (result.data?.user) {
        done(result.data.user as AuthUser)
      }
    } catch {
      setError(t('Something went wrong. Try again.'))
    } finally {
      setLoading(false)
    }
  }

  const pick = async (p: SignInProvider) => {
    setError('')
    setOpening(p.id)
    const failed = await signInWith(p, { callbackURL: nextPath(location.search) })
    if (failed) {
      setError(failed)
      setOpening(null)
    }
  }

  // Passkeys (1.11): the button, and the browser offering one in the email
  // field where it can (conditional UI).
  // `quiet`: the browser's own offer, which the person didn't ask for, never says it failed (an IP host's SecurityError,
  // a server that won't give it options); it speaks only once they picked a passkey from it. The button always does.
  // `asked`: verify was asked (a passkey was picked). The passkey client names a verify that threw (the network)
  // AUTH_CANCELLED, as it does any error the browser's side throws that isn't WebAuthn's own: so AUTH_CANCELLED once
  // verify was asked is the request failing after the passkey worked, and before it the passkey. Any other failure says
  // the server's words; one with none is the server's 500 with no body ("Something went wrong. Try again.", as the
  // password form says), or a proxy's 502–504 page in place of an API that's down or too slow (fix round 7, SHOULD-3)
  const passkeyDone = async (res: { data?: unknown; error?: { code?: string; message?: string; status?: number } | null }, { quiet = false, asked = false } = {}) => {
    if (res.data) {
      // It answers with the session only: who that is comes from the session.
      const session = await authClient.getSession({ query: { disableCookieCache: true } })
      if (session.data?.user) done(session.data.user as AuthUser)
    } else if (res.error && (asked || !quiet)) {
      const e = res.error
      setError(e.code === 'AUTH_CANCELLED'
        ? (asked ? t("Can't reach the server.") : t('That passkey didn’t work.'))
        : authWords(e, [502, 503, 504].includes(e.status ?? 0) ? t("Can't reach the server.") : t('Something went wrong. Try again.')))
    }
  }
  const withPasskey = async () => {
    setError('')
    // (no WebAuthn here: an insecure page, or a browser without it, as Playwright's Linux WebKit. The passkey client
    // would throw before asking for one, and the button would go back without a word: fix round 5, N-6)
    if (typeof window.PublicKeyCredential !== 'function') {
      setError(t('This browser can’t use passkeys here.'))
      return
    }
    setOpening('passkey')
    let asked = false
    // (the passkey client asks for the options outside its own try, so a network failure there throws: the button said
    // nothing and stayed on "Waiting for your passkey…", fix round 6, S-2)
    try {
      const res = await authClient.signIn.passkey({ fetchOptions: { onRequest: () => { asked = true } } })
      await passkeyDone(res, { asked })
    } catch {
      setError(t("Can't reach the server."))
    } finally {
      setOpening(null)
    }
  }
  useEffect(() => {
    // Not in the desktop app (0.9.16): Electron answers yes to conditional mediation but has no autofill to put a
    // passkey in, so the quiet request became Windows' own passkey dialog the moment the page opened, with no click.
    // The button below still works there.
    if (desktop) return
    const pk = window.PublicKeyCredential as (typeof PublicKeyCredential & { isConditionalMediationAvailable?: () => Promise<boolean> }) | undefined
    void pk?.isConditionalMediationAvailable?.().then((ok) => {
      if (!ok) return
      // (verify is asked only after the person picked a passkey in the field's list)
      let picked = false
      // (its options request failing on the network throws, as the button's does: the quiet offer says nothing of it)
      void authClient.signIn.passkey({ autoFill: true, fetchOptions: { onRequest: () => { picked = true } } }).then((res) => passkeyDone(res, { quiet: true, asked: picked }), () => {})
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async () => {
    setRetrying(true)
    await useAuthStore.getState().retrySignOut()
    setRetrying(false)
  }

  if (needsCode) return <TwoFactorStep onDone={done} onBack={() => { setNeedsCode(false); setPassword('') }} />

  return (
    <AuthCard languages after={<WhoRuns className="mt-5 w-full max-w-[400px] text-balance px-2 text-center text-[13px] leading-[1.55] text-muted" />} title={t('Sign in')} subtitle={ended ? t('You’ve been signed out, sign back in & pick up where you left off.') : t('Welcome back.')}>
      {unreached && (
        <div role="status" id="sign-out-unreached" className="mb-5 rounded-12 bg-warn/10 px-3.5 py-3 text-sm leading-relaxed text-ink">
          <p>{t('Slandr couldn’t reach the server to end your session, so this browser may still be signed in. Try again, or end it from Your account → Sessions on another device.')}</p>
          <button type="button" onClick={() => void retry()} disabled={retrying} className={`${secondaryButton} mt-2.5 h-9 text-sm`}>
            {retrying ? t('Trying again…') : t('Try again')}
          </button>
        </div>
      )}
      <button type="button" onClick={() => void withPasskey()} disabled={!!opening}
        className="mb-1 flex h-12 w-full items-center justify-center gap-2.5 rounded-10 border border-ink bg-surface text-[15px] font-semibold text-ink hover:bg-hover disabled:opacity-60">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4" /><path d="M2 21c0-3.9 3.1-7 7-7 1.4 0 2.7.4 3.8 1.1" /><circle cx="18" cy="15" r="2.5" /><path d="M18 17.5V22M18 20h2" /></svg>
        {opening === 'passkey' ? t('Waiting for your passkey…') : t('Sign in with a passkey')}
      </button>
      <OrDivider />
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="email" className={labelClass}>{t('Email')}</label>
          <input id="email" type="email" autoComplete="email webauthn" placeholder={t('you@example.com')} className={inputClass}
            value={email} onChange={(e) => setEmail(e.target.value)} required aria-describedby={error ? 'sign-in-error' : undefined} />
        </div>
        <div className="relative">
          <label htmlFor="password" className={labelClass}>{t('Password')}</label>
          <input id="password" type="password" autoComplete="current-password" className={inputClass}
            value={password} onChange={(e) => setPassword(e.target.value)} required aria-describedby={error ? 'sign-in-error' : undefined} />
          {/* After the field for the keyboard (Email, Password, then Forgot?: K10); drawn beside the label as before */}
          <Link to={forgot} className="absolute right-0 top-0 text-[13px] font-semibold text-accent before:absolute before:-inset-x-2 before:-bottom-2 before:top-[-18px] before:content-['']">{t('Forgot?')}</Link>
        </div>
        {error && <p id="sign-in-error" role="alert" className="text-sm text-danger">{error}{lockedOut && <> <Link to={forgot} className="font-semibold underline">{instance?.emailEnabled === false ? t('Ask the Admins') : t('Reset your password')}</Link></>}</p>}
        <button type="submit" disabled={loading} className={`${primaryButton} w-full rounded-10`}>
          {loading ? t('Signing in…') : t('Sign in')}
        </button>
      </form>
      {providers.length > 0 && (
        <>
          <OrDivider />
          <ProviderButtons providers={providers} onPick={(p) => void pick(p)} busy={opening} />
        </>
      )}
      <p className="mt-6 text-balance border-t border-line pt-5 text-center text-sm text-muted">
        {instance?.openRegistration ? (
          <>
            {t('New here?')}{' '}
            <Link to={`/register${location.search}`} className="font-semibold text-accent">{t('Create an account')}</Link>
          </>
        ) : (
          <>{t('Registration is invite-only.')} <span className="block">{t('Have an invite link? Open it directly.')}</span></>
        )}
      </p>
    </AuthCard>
  )
}
