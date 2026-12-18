import { useEffect, useRef, useState } from 'react'
import { PageBones } from '../components/ui/Bones'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api'
import { authClient, requestPasswordReset } from '../lib/auth-client'
import { SignUpCheckRow, isCheckRefusal, useSignUpCheck } from '../components/ui/SignUpCheck'
import { CHECK_HEADER } from '../lib/signUpCheck/solve'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { AuthCard, nextPath } from '../components/ui/AuthCard'
import { inputClass, labelClass, primaryButton } from '../components/ui/Modal'
import { Rule } from './account/Security'

/**
 * Forgot password (1.4). With email on, a reset link goes to the address.
 * Without it, the request goes to the instance's Admins, who hand over a
 * one-time link. Either way the reply is the same whether or not the
 * address has an account.
 */
export default function ForgotPassword() {
  const { t } = useTranslation()
  const instance = useInstanceStore((s) => s.info)
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const byEmail = !!instance?.emailEnabled
  const name = instance?.name ?? t('this instance')
  // Back to sign in with where they came from (0103-first-hour: an invite's Forgot?), when ?next= is a path on this site
  // (nextPath's rule); not into the emailed link, which the server makes on its own
  const back = nextPath(useLocation().search)
  const signIn = back === '/' ? '/login' : `/login?next=${encodeURIComponent(back)}`

  // The sign-up check (0.10.0 k4c3): a reset request is checked too, by email or to the Admins
  const check = useSignUpCheck('reset')
  const sending = useRef(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      // (each way's answer as one shape: refused by the check, failed otherwise, or sent)
      const ask = async (answer: string | null): Promise<'sent' | { code?: unknown }> => {
        if (byEmail) {
          const res = await requestPasswordReset({ email, redirectTo: `${window.location.origin}/reset-password` }, answer)
          return res.error ? { code: (res.error as { code?: unknown }).code } : 'sent'
        }
        return api.post('/api/password-resets/request', { email }, answer ? { [CHECK_HEADER]: answer } : undefined)
          .then(() => 'sent' as const, (err: unknown) => ({ code: err instanceof ApiError ? err.body.code : undefined }))
      }
      const res = await check.send(ask, (r) => (r === 'sent' ? 'ok' : isCheckRefusal(r) ? 'refused' : 'error'))
      // (null: no answer could be had, and the row says so)
      if (res === 'sent') setSent(true)
      else if (res) setError(t('Something went wrong. Try again.'))
    } catch {
      setError(t('Something went wrong. Try again.'))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <AuthCard languages title={byEmail ? t('Check your email') : t('Request sent')}>
        <p role="status" className="mb-6 text-center text-sm text-muted">
          {byEmail
            ? t('If {{email}} has an account on {{instance}}, a link to choose a new password is on its way. It works once, for an hour.', { email, instance: name })
            : t('Your request was sent to the Admins of {{instance}}. If {{email}} has an account, one of them will get in touch with a one-time link.', { email, instance: name })}
        </p>
        <Link to={signIn} className={`${primaryButton} flex w-full items-center justify-center rounded-10`}>{t('Back to sign in')}</Link>
      </AuthCard>
    )
  }

  return (
    <AuthCard languages
      title={t('Forgot your password?')}
      subtitle={byEmail
        ? t("Enter your account's email and we'll send you a link to choose a new one.")
        : t("{{instance}} doesn't send email. Ask its Admins for a one-time reset link.", { instance: name })}
    >
      <form onSubmit={submit} onFocus={check.start} className="space-y-4">
        <div>
          <label htmlFor="email" className={labelClass}>{t('Email')}</label>
          <input id="email" type="email" autoComplete="email" placeholder={t('you@example.com')} className={inputClass}
            value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <SignUpCheckRow check={check} />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button type="submit" className={`${primaryButton} w-full rounded-10`}>
          {busy ? t('Sending…') : byEmail ? t('Send reset link') : t('Ask the Admins')}
        </button>
      </form>
      <p className="mt-6 border-t border-line pt-5 text-center text-sm text-muted">
        {t('Remembered it?')} <Link to={signIn} className="font-semibold text-accent">{t('Sign in')}</Link>
      </p>
    </AuthCard>
  )
}

/** Choose a new password with a one-time link, from an email or an Admin. */
export function ResetPassword() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const signedInUser = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const [account, setAccount] = useState<{ email: string; name: string } | null | 'invalid'>(null)
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!token) { setAccount('invalid'); return }
    api.get<{ email: string; name: string }>(`/api/password-resets/token?token=${encodeURIComponent(token)}`)
      .then(setAccount)
      .catch(() => setAccount('invalid'))
  }, [token])

  const rules = {
    length: next.length >= 8 && next.length <= 128,
    match: next.length > 0 && next === confirm,
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const res = await authClient.resetPassword({ newPassword: next, token })
    setBusy(false)
    if (res.error) {
      if (res.error.code === 'INVALID_TOKEN') setAccount('invalid')
      else setError(res.error.message ?? t('Could not change your password.'))
      return
    }
    // Every session of that account is gone now, this one included if it
    // was theirs. Signed out here without forgetting which conversations
    // were encrypted (0.10.0 E1 fix round 1): only Sign out and deleting the
    // account forget that.
    if (signedInUser && account && account !== 'invalid' && signedInUser.email === account.email) await logout({ forget: false })
    setDone(true)
  }

  if (done) {
    return (
      <AuthCard languages title={t('Password changed')}>
        <p role="status" className="mb-6 text-center text-sm text-muted">{t("You're signed out everywhere. Sign in with your new password.")}</p>
        <Link to="/login" className={`${primaryButton} flex w-full items-center justify-center rounded-10`}>{t('Sign in')}</Link>
      </AuthCard>
    )
  }

  if (account === 'invalid') {
    return (
      <AuthCard languages title={t("This link doesn't work")}>
        <p role="alert" className="mb-6 text-center text-sm text-muted">{t('Reset links work once, for an hour. This one has expired or was already used.')}</p>
        <Link to="/forgot-password" className={`${primaryButton} flex w-full items-center justify-center rounded-10`}>{t('Ask for a new one')}</Link>
      </AuthCard>
    )
  }

  if (!account) return <PageBones label={t('Checking your reset link')} />

  return (
    <AuthCard languages title={t('Choose a new password')} subtitle={t('For {{name}} ({{email}}).', { name: account.name, email: account.email })}>
      <form onSubmit={submit} className="space-y-4">
        <input type="email" autoComplete="username" value={account.email} readOnly hidden />
        <div>
          <label htmlFor="new-password" className={labelClass}>{t('New password')}</label>
          <input id="new-password" type="password" autoComplete="new-password" className={inputClass} maxLength={128}
            value={next} onChange={(e) => setNext(e.target.value)} required aria-describedby="password-rules" />
        </div>
        <div>
          <label htmlFor="confirm-password" className={labelClass}>{t('Confirm new password')}</label>
          <input id="confirm-password" type="password" autoComplete="new-password" className={inputClass} maxLength={128}
            value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </div>
        <ul id="password-rules" aria-live="polite" className="space-y-0.5">
          <Rule ok={rules.length}>{t('8 to 128 characters')}</Rule>
          <Rule ok={rules.match}>{t('Both passwords match')}</Rule>
        </ul>
        <p className="text-[13px] text-muted">{t('Changing it signs you out everywhere.')}</p>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button type="submit" disabled={busy || !rules.length || !rules.match} className={`${primaryButton} w-full rounded-10`}>
          {busy ? t('Changing…') : t('Change password')}
        </button>
      </form>
    </AuthCard>
  )
}
