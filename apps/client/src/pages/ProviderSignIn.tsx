import { useEffect, useState } from 'react'
import { PageBones } from '../components/ui/Bones'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { UserNameSchema, type PendingProviderSignIn } from '@slandr/shared'
import { api } from '../lib/api'
import { authClient, connectProvider, signInWith } from '../lib/auth-client'
import { useAuthStore, type AuthUser } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { SignUpTerms } from '../components/ui/AcceptAbout'
import { useSignUpTerms } from '../lib/about'
import { AuthCard } from '../components/ui/AuthCard'
import { ProviderMark } from '../components/ui/ProviderButtons'
import { TwoFactorStep } from '../components/auth/TwoFactorStep'
import { inputClass, labelClass, primaryButton, secondaryButton } from '../components/ui/Modal'

// Why a provider sign-in stopped, in words (?error= from Better Auth, or
// our own refusals in lib/auth.ts). With no sign-in waiting (it expired, or it never started) the provider isn't known:
// a whole sentence of its own then (before 0.9.20 that read "with that that account account").
function problem(code: string, provider: string | null) {
  const t = i18n.t.bind(i18n)
  switch (code) {
    case 'invite_only': return t('Registration here is invite-only. Open your invite link and continue from there.')
    case 'invite_used_up': return t('That invite has been used up or has expired. Ask for a new one.')
    // Instance admin → Access (0.10.0): a server's invite that makes no account here, or no more
    case 'invite_no_accounts': return t('New accounts can’t be made with a server’s invite here. Ask for an instance invite, or sign in with an account you have.')
    case 'invite_sign_ups_used': return t('That invite has made as many accounts as it may. Ask for a new one, or sign in with an account you have.')
    case 'invite_not_found': return t('That invite doesn’t exist any more. Ask for a new one.')
    case 'not_set_up': return t('This instance hasn’t been set up yet.')
    // Being deleted with everything it posted (0.9.21): no sign-in of any kind meanwhile, as with a password
    case 'erasing': return t('This account is being deleted, with everything it posted. It can’t be signed in to; an email comes when it’s finished.')
    // A provider sign-up without the rules and terms ticked (0.9.21), as the email one is refused
    case 'rules_not_accepted': return t('An account here starts with accepting its rules and terms. Open the invite again, tick the box, and continue.')
    // The front page or the privacy notice saved while the page showed it (1.0.0), as the email sign-up is refused
    case 'about_changed': return t('The rules changed while you were reading. Have a look at the new version, then continue.')
    case 'privacy_changed': return t('The privacy notice changed while you were reading. Have a look at the new version, then continue.')
    // An account an Admin deactivated for abuse had this email or this sign-in account (0.9.18, part four)
    case 'account_refused': return provider
      ? t('An account can’t be made or connected here with that {{provider}} account.', { provider })
      : t('That sign-in can’t be used to make or connect an account here.')
    case 'access_denied': return provider
      ? t('You didn’t allow signing in with {{provider}}. Nothing changed.', { provider })
      : t('You didn’t allow signing in with that account. Nothing changed.')
    case 'email_not_found':
    case 'email_is_missing': return provider
      ? t('{{provider}} didn’t share an email address, and an account here needs one. Check your {{provider}} settings, or sign in another way.', { provider })
      : t('That account didn’t share an email address, and an account here needs one. Check its settings, or sign in another way.')
    case 'state_mismatch':
    case 'please_restart_the_process':
    case 'state_not_found': return t('That took too long, or finished in a different browser. Try again.')
    default: return provider
      ? t('Signing in with {{provider}} didn’t work ({{code}}). Try again, or sign in another way.', { provider, code: code.replace(/_/g, ' ') })
      : t('Signing in didn’t work ({{code}}). Try again, or sign in another way.', { code: code.replace(/_/g, ' ') })
  }
}

/**
 * /sign-in/provider: where a provider sign-in comes back when it can't
 * finish. Nobody here uses that account yet (1.8: create one, or sign in
 * to connect it), its email already has an account (1.9: sign in to
 * connect), or something went wrong.
 */
export default function ProviderSignIn() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const error = params.get('error') ?? ''
  const invite = /^[A-Za-z0-9_-]{1,64}$/.test(params.get('invite') ?? '') ? params.get('invite') : null
  const navigate = useNavigate()
  const instance = useInstanceStore((s) => s.info)
  const signedIn = useAuthStore((s) => s.signedIn)
  const [pending, setPending] = useState<PendingProviderSignIn | null | undefined>(undefined)
  const [name, setName] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [needsCode, setNeedsCode] = useState(false)
  const [busy, setBusy] = useState(false)
  // About <instance> (0.7.2): accepted here once it's written; the privacy notice (1.0.0) shown beside it
  const terms = useSignUpTerms()
  const { mustAccept, accepted } = terms
  const [formError, setFormError] = useState('')

  useEffect(() => {
    api.get<{ pending: PendingProviderSignIn }>('/api/sign-in/pending')
      .then(({ pending: p }) => {
        setPending(p)
        setName(p.name)
        setEmail(p.reason === 'exists' ? p.email : '')
        setConnecting(p.reason === 'exists')
      })
      .catch(() => setPending(null))
  }, [])

  const cancel = async () => {
    await api.delete('/api/sign-in/pending').catch(() => undefined)
    navigate('/login', { replace: true })
  }

  if (pending === undefined) return <PageBones label={t('Loading sign-in')} />

  const providerName = pending?.provider.name ?? null
  // Something went wrong, or there's nothing waiting (it expired: 10 minutes).
  if (!pending || !['signup_disabled', 'account_not_linked', 'invite_only'].includes(error)) {
    return (
      <AuthCard title={t('That didn’t work')} subtitle={error ? problem(error, providerName) : t('That sign-in has expired. Start again.')}>
        {/* The rules not ticked (0.9.21): back to the invite's page, where the box is */}
        {['rules_not_accepted', 'about_changed', 'privacy_changed'].includes(error) && invite
          ? <Link to={`/i/${invite}`} className={`${secondaryButton} w-full rounded-10`}>{t('Back to the invite')}</Link>
          : <Link to="/login" className={`${secondaryButton} w-full rounded-10`}>{t('Back to sign in')}</Link>}
      </AuthCard>
    )
  }

  const { provider } = pending
  // After signing in: connect the provider (it leaves for the provider and comes back).
  const signedInThenConnect = async (user: AuthUser) => {
    signedIn(user)
    const failed = await connectProvider(provider)
    if (failed) {
      setBusy(false)
      setNeedsCode(false)
      setFormError(failed.message)
    }
  }

  const signInToConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setFormError('')
    const res = await authClient.signIn.email({ email, password })
    if (res.error) {
      setBusy(false)
      setFormError(res.error.message ?? t('Sign in failed'))
      return
    }
    if ((res.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
      setNeedsCode(true)
      return
    }
    await signedInThenConnect(res.data!.user as AuthUser)
  }

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setFormError('')
    const failed = await signInWith(provider, {
      requestSignUp: true,
      name: name.trim(),
      inviteCode: pending.inviteCode,
      ...terms.sent,
      callbackURL: pending.inviteCode ? `/i/${pending.inviteCode}` : '/',
    })
    if (failed) {
      setBusy(false)
      setFormError(failed)
    }
  }

  if (needsCode) {
    return (
      <TwoFactorStep
        onDone={signedInThenConnect}
        onBack={() => { setNeedsCode(false); setBusy(false); setPassword('') }}
        note={
          <p className="mb-4 rounded-10 bg-sidebar px-3.5 py-2.5 text-[13px] leading-normal text-ink-soft">
            {t('Once {{provider}} is connected, signing in with it skips this code. Turn on 2FA at {{provider}} too.', { provider: provider.name })}
          </p>
        }
      />
    )
  }

  const canCreate = pending.reason === 'new' && (instance?.openRegistration || !!pending.inviteCode)
  const nameOk = UserNameSchema.safeParse(name.trim()).success

  const who = (
    <div className="mb-5 flex items-center gap-3 rounded-xl border border-line bg-sidebar px-3.5 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface"><ProviderMark provider={provider} size={22} /></span>
      <div className="min-w-0">
        <div className="break-words text-sm font-semibold">{t('Signed in to {{provider}} as {{name}}', { provider: provider.name, name: pending.login ?? pending.name })}</div>
        <div className="break-words text-[13px] text-muted">{pending.email}</div>
      </div>
    </div>
  )

  const connectForm = (
    <form onSubmit={signInToConnect} className="space-y-4">
      <div>
        <label htmlFor="connect-email" className={labelClass}>{t('Email')}</label>
        <input id="connect-email" type="email" autoComplete="email" className={`${inputClass} ${pending.reason === 'exists' ? '!bg-sidebar' : ''}`}
          readOnly={pending.reason === 'exists'} value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor="connect-password" className={labelClass}>{t('Password')}</label>
          <Link to="/forgot-password" className="relative text-[13px] font-semibold text-accent before:absolute before:-inset-x-2 before:-bottom-2 before:top-[-18px] before:content-['']">{t('Forgot?')}</Link>
        </div>
        <input id="connect-password" type="password" autoComplete="current-password" className={inputClass}
          value={password} onChange={(e) => setPassword(e.target.value)} required />
      </div>
      {formError && <p role="alert" className="text-sm text-danger">{formError}</p>}
      <button type="submit" disabled={busy} className={`${primaryButton} w-full rounded-10`}>
        {busy ? t('Signing in…') : t('Sign in and connect {{provider}}', { provider: provider.name })}
      </button>
    </form>
  )

  if (pending.reason === 'exists') {
    return (
      <AuthCard title={t('You already have an account')} subtitle={t('{{email}} already signs in here. Sign in with your password to connect {{provider}}; after that, either one signs you in.', { email: pending.email, provider: provider.name })}>
        {who}
        {connectForm}
        <p className="mt-5 border-t border-line pt-4 text-center text-[13px] leading-normal text-muted">
          <Trans t={t}>Not your account? <button type="button" onClick={() => void cancel()} className="font-semibold text-accent">Cancel</button>. Nothing is connected until you sign in.</Trans>
        </p>
      </AuthCard>
    )
  }

  return (
    <AuthCard title={t('New here?')} subtitle={t('No account here uses this {{provider}} account or {{email}} yet.', { provider: provider.name, email: pending.email })}>
      {who}
      {canCreate ? (
        <form onSubmit={create} className="space-y-4">
          <div>
            <label htmlFor="new-name" className={labelClass}>{t('Display name')}</label>
            <input id="new-name" autoComplete="name" className={inputClass} minLength={2} maxLength={64}
              value={name} onChange={(e) => setName(e.target.value)} required aria-describedby="new-name-hint" />
            <p id="new-name-hint" className="mt-1.5 text-[13px] text-muted">{t('From {{provider}}. Change it if you like.', { provider: provider.name })}</p>
          </div>
          <SignUpTerms terms={terms} />
          {!connecting && formError && <p role="alert" className="text-sm text-danger">{formError}</p>}
          <button type="submit" disabled={busy || !nameOk || (mustAccept && !accepted)} className={`${primaryButton} w-full rounded-10`}>
            {busy && !connecting ? t('Opening…') : t('Create my account')}
          </button>
          {pending.emailVerified && (
            <p className="text-[13px] leading-normal text-muted">{t('Your email counts as confirmed: {{provider}} says it has checked it.', { provider: provider.name })}</p>
          )}
        </form>
      ) : (
        <p className="rounded-xl bg-sidebar px-4 py-3.5 text-sm leading-normal text-ink-soft">
          <Trans t={t}>{{ instance: instance?.name ?? t('This instance') }} is invite-only. To create an account, open your invite link and choose <strong>Continue with {{ provider: provider.name }}</strong> there.</Trans>
        </p>
      )}
      <div className="mt-6 border-t border-line pt-5">
        {connecting ? (
          <>
            <p className="mb-4 text-sm leading-normal text-ink-soft">{t('Sign in to your account and {{provider}} is connected to it. After that, either one signs you in.', { provider: provider.name })}</p>
            {connectForm}
          </>
        ) : (
          <p className="text-sm text-muted">
            {t('Already have an account here?')}{' '}
            <button type="button" onClick={() => { setConnecting(true); setFormError('') }} className="font-semibold text-accent">{t('Sign in to connect {{provider}}', { provider: provider.name })}</button>
          </p>
        )}
      </div>
      <div className="mt-4 text-center">
        <button type="button" onClick={() => void cancel()} className="h-10 text-[13px] font-semibold text-accent">{t('Cancel')}</button>
      </div>
    </AuthCard>
  )
}
