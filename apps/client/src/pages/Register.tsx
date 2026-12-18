import { useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuthStore, type AuthUser } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { AuthCard, nextPath } from '../components/ui/AuthCard'
import { inputClass, labelClass, primaryButton } from '../components/ui/Modal'
import { SignUpTerms } from '../components/ui/AcceptAbout'
import { JoinInviteDialog } from '../components/dialogs/JoinInviteDialog'
import { TERMS_CHANGED, termsChanged, useSignUpTerms } from '../lib/about'
import { signUpEmail } from '../lib/auth-client'
import { SignUpCheckRow, isCheckRefusal, useSignUpCheck } from '../components/ui/SignUpCheck'

export default function Register() {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const signedIn = useAuthStore((s) => s.signedIn)
  const instance = useInstanceStore((s) => s.info)
  // About <instance> (0.7.2): accepted here once it's written; the privacy notice (1.0.0) shown beside it
  const terms = useSignUpTerms()
  const { mustAccept, accepted } = terms
  const [joining, setJoining] = useState(false)
  // The public page whose Create an account led here (0.9.19, ?from= in the address the press sent the browser to):
  // held in memory and the address only, and sent with the sign-up, which counts it
  const [from] = useState(() => new URLSearchParams(location.search).get('from'))

  // The sign-up check (0.10.0 k4c3): from the form's first focus. Pressed before it's done, the button says so and the
  // form sends once it is (not disabled meanwhile: one press is one sign-up, `sending` holds the rest)
  const check = useSignUpCheck('sign-up')
  const sending = useRef(false)
  const [waiting, setWaiting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (sending.current) return
    sending.current = true
    setError('')
    setWaiting(true)
    try {
      const body = { name: name.trim(), email, password, ...terms.sent, ...(from && { from }) }
      const result = await check.send((answer) => { setLoading(true); return signUpEmail(body, answer).finally(() => setLoading(false)) },
        (r) => (!r.error ? 'ok' : isCheckRefusal(r.error) ? 'refused' : 'error'))
      if (!result) return
      if (result.error) {
        setError(result.error.message ?? t('Sign up failed'))
        // Saved while this page showed it (1.0.0): the new texts load, and the box asks again
        if (TERMS_CHANGED.has(result.error.code ?? '')) void termsChanged()
      } else if (result.data?.user) {
        signedIn(result.data.user as AuthUser)
        navigate(nextPath(location.search), { replace: true })
      }
    } catch {
      setError(t('Something went wrong. Try again.'))
    } finally {
      sending.current = false
      setWaiting(false)
    }
  }

  const signInLink = (
    <p className="mt-6 border-t border-line pt-5 text-center text-sm text-muted">
      {t('Already have an account?')}{' '}
      <Link to={`/login${location.search}`} className="font-semibold text-accent">{t('Sign in')}</Link>
    </p>
  )

  // Invite links carry their own sign-up form (Accept an invite).
  if (!instance?.openRegistration) {
    return (
      <AuthCard languages title={t('Create your account')} subtitle={t('Invite-only right now.')}>
        <p className="text-balance text-center text-sm leading-relaxed text-muted">{t('You need an invite link to create an account here.')}</p>
        <button type="button" onClick={() => setJoining(true)} className={`${primaryButton} mt-5 w-full rounded-10`}>{t('I have an invite')}</button>
        {signInLink}
        {joining && <JoinInviteDialog onClose={() => setJoining(false)} />}
      </AuthCard>
    )
  }

  return (
    <AuthCard languages title={t('Create your account')}>
      <form onSubmit={handleSubmit} onFocus={check.start} className="space-y-4">
        <div>
          <label htmlFor="name" className={labelClass}>{t('Display name')}</label>
          <input id="name" autoComplete="name" className={inputClass} minLength={2} maxLength={64}
            value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div>
          <label htmlFor="email" className={labelClass}>{t('Email')}</label>
          <input id="email" type="email" autoComplete="email" placeholder={t('you@example.com')} className={inputClass}
            value={email} onChange={(e) => setEmail(e.target.value)} required />
          <p className="mt-1.5 text-[13px] text-muted">{t('You\'ll sign in with this.')}</p>
        </div>
        <div>
          <label htmlFor="password" className={labelClass}>{t('Password')}</label>
          <input id="password" type="password" autoComplete="new-password" className={inputClass} minLength={8} maxLength={128}
            value={password} onChange={(e) => setPassword(e.target.value)} required />
          <p className="mt-1.5 text-[13px] text-muted">{t('8 to 128 characters.')}</p>
        </div>
        <SignUpTerms terms={terms} />
        <SignUpCheckRow check={check} />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button type="submit" disabled={loading || (mustAccept && !accepted)} className={`${primaryButton} w-full rounded-10`}>
          {loading || waiting ? t('Creating account…') : t('Create account')}
        </button>
      </form>
      {signInLink}
    </AuthCard>
  )
}
