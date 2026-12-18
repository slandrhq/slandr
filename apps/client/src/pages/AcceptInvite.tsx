import { useEffect, useRef, useState } from 'react'
import { PageBones } from '../components/ui/Bones'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api'
import { authClient, signInWith, signUpEmail } from '../lib/auth-client'
import { DASHBOARD, type SignInProvider } from '@slandr/shared'
import { FrontPageLink } from '../components/ui/FrontPageLink'
import { useInstanceStore } from '../stores/instanceStore'
import { OrDivider, ProviderButtons } from '../components/ui/ProviderButtons'
import { TwoFactorStep } from '../components/auth/TwoFactorStep'
import type { InvitePreview } from '../lib/types'
import { useAuthStore, type AuthUser } from '../stores/authStore'
import { useServerStore } from '../stores/serverStore'
import { AcceptAboutBox, SignUpTerms } from '../components/ui/AcceptAbout'
import { Mark } from '../components/brand/Logo'
import { desktop } from '../lib/desktop'
import { useTouch } from '../lib/media'
import { TERMS_CHANGED, termsChanged, useSignUpTerms } from '../lib/about'
import { AuthCard } from '../components/ui/AuthCard'
import { RemovedCard } from './Removed'
import { inputClass, labelClass, primaryButton, secondaryButton } from '../components/ui/Modal'
import { dateTimeLong } from '../lib/clock'
import { withDeviceMark } from '../lib/deviceMark'
import { AgeQuestion } from '../components/channel/AgeGate'
import { SignUpCheckRow, isCheckRefusal, useSignUpCheck } from '../components/ui/SignUpCheck'

/**
 * /i/:code: what someone sees when they open an invite link (1.2).
 * A server invite joins that server; signed out, you sign in or create an
 * account right here and join in the same step. An instance invite only
 * creates an account (registration is otherwise invite-only).
 */
export default function AcceptInvite() {
  const { t } = useTranslation()
  // Codes and a server's own word (0.9.2) are lowercase, however the link was typed.
  const code = (useParams().code ?? '').toLowerCase()
  // The public server's page whose Join led here (0.9.19, ?from= in the address): held in memory and the address only,
  // and sent with a sign-up, which counts it
  const [from] = useState(() => new URLSearchParams(window.location.search).get('from'))
  const touch = useTouch()
  const user = useAuthStore((s) => s.user)
  const isInitialized = useAuthStore((s) => s.isInitialized)
  const signedIn = useAuthStore((s) => s.signedIn)
  const loadServers = useServerStore((s) => s.loadServers)
  const navigate = useNavigate()
  const [preview, setPreview] = useState<InvitePreview | null>(null)
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [needsCode, setNeedsCode] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  // An 18+ server's invite to an account that hasn't said it's 18 or older (fix round 4): the question, then the join again
  const [askAge, setAskAge] = useState(false)
  const saysAdult = (err: unknown) => err instanceof ApiError && err.body?.code === 'SAY_ADULT'
  const providers = useInstanceStore((s) => s.info?.signInProviders) ?? []
  // About <instance> (0.7.2): accepted here by new accounts once it's written; the privacy notice (1.0.0) shown beside it
  const terms = useSignUpTerms()
  const { mustAccept, accepted, setAccepted } = terms
  // A provider button pressed before the box is ticked (0.9.21): said under the buttons, and nothing leaves the page
  const [tickFirst, setTickFirst] = useState(false)
  // The sign-up check (0.10.0 k4c3, board A2) on the form that makes an account: an instance invite's, or a server
  // invite's once Create an account is chosen (it starts then). Signing in to join asks nothing, nor do the providers
  const check = useSignUpCheck('sign-up')
  const sending = useRef(false)
  // Pressed while the check is still working: the button says so, and stays pressable (it sends once, when it's done)
  const [checking, setChecking] = useState(false)

  // Once auth is known, so alreadyMember is answered for the right person.
  // Not refetched on sign-in here: this page joins straight away then.
  useEffect(() => {
    if (!isInitialized) return
    api.get<InvitePreview>(`/api/invites/${code}`)
      .then(setPreview)
      .catch((err) => setError(err instanceof ApiError && err.status !== 404 ? err.message : t("This invite link doesn't work.")))
  }, [code, isInitialized, t])

  const join = async () => {
    const { serverId, channelId } = await api.post<{ serverId: string; channelId: string | null }>(`/api/invites/${code}/accept`, await withDeviceMark())
    await loadServers()
    navigate(channelId ? `/channels/${serverId}/${channelId}` : `/channels/${serverId}`, { replace: true })
  }

  const updateUser = useAuthStore((s) => s.updateUser)
  const reactivateAndJoin = async () => {
    setBusy(true)
    try {
      const { serverId, channelId } = await api.post<{ serverId: string; channelId: string | null }>(`/api/invites/${code}/accept`, await withDeviceMark())
      updateUser({ deactivatedAt: null })
      await loadServers()
      navigate(channelId ? `/channels/${serverId}/${channelId}` : `/channels/${serverId}`, { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not join. Try again.'))
      setBusy(false)
    }
  }

  // An instance host invite opened by someone with an account (0.9.20): they become a Host, and go to their dashboard
  const becomeHost = async () => {
    setBusy(true)
    try {
      await api.post(`/api/invites/${code}/accept`, await withDeviceMark())
      await useAuthStore.getState().loadInstanceAccess()
      navigate('/home', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
      setBusy(false)
    }
  }

  const joinSignedIn = async () => {
    setBusy(true)
    try {
      await join()
    } catch (err) {
      if (saysAdult(err)) { setAskAge(true); setBusy(false); return }
      setError(err instanceof ApiError ? err.message : t('Could not join. Try again.'))
      setBusy(false)
    }
  }

  // Signed out: create an account with the invite (which also joins a
  // server invite's server), or sign in; then open the server.
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!preview || sending.current) return
    sending.current = true
    setFormError('')
    setBusy(true)
    const signUp = creating || preview.kind === 'instance'
    setChecking(signUp)
    try {
      const body = { name: name.trim(), email, password, inviteCode: code, ...terms.sent, ...(from && { from }) }
      const result = signUp
        ? await check.send((answer) => { setChecking(false); return signUpEmail(body, answer) }, (r) => (!r.error ? 'ok' : isCheckRefusal(r.error) ? 'refused' : 'error'))
        : await authClient.signIn.email({ email, password })
      // (no answer to the sign-up check could be had: its row says so)
      if (!result) { setBusy(false); return }
      if (result.error) {
        setFormError(result.error.message ?? (signUp ? t('Could not create your account') : t('Sign in failed')))
        // Saved while this page showed it (1.0.0): the new texts load, and the box asks again
        if (signUp && TERMS_CHANGED.has(result.error.code ?? '')) void termsChanged()
        setBusy(false)
        return
      }
      // 2FA: the code first, then the same as below (1.7).
      if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
        setNeedsCode(true)
        setBusy(false)
        return
      }
      await afterSignIn(result.data!.user as AuthUser)
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : t('Something went wrong. Try again.'))
      setBusy(false)
    } finally {
      sending.current = false
      setChecking(false)
    }
  }

  // Signed in (or up): open the server, or Home for an instance invite.
  const afterSignIn = async (user: AuthUser) => {
    if (!preview) return
    try {
      signedIn(user)
      if (user.deactivatedAt && preview.kind === 'server') {
        // Signing in to a deactivated account from an invite: joining brings it back.
        await join()
        updateUser({ deactivatedAt: null })
        return
      }
      if (preview.kind === 'instance') {
        navigate('/', { replace: true })
      } else {
        // After signing up this finds the landing channel without using the
        // invite again: the account already joined.
        await join()
      }
    } catch (err) {
      setNeedsCode(false)
      // Signed up (or in) through an 18+ server's invite without having said 18 or older: its question, here
      if (saysAdult(err)) { setAskAge(true); setBusy(false); return }
      setFormError(err instanceof ApiError ? err.message : t('Something went wrong. Try again.'))
      setBusy(false)
    }
  }

  // Through a provider (1.10): a new account is made with this invite (and
  // joins its server); someone who already connected it just signs in.
  const pick = async (p: SignInProvider) => {
    setFormError('')
    // The rules and terms come first, as for an email sign-up (the server refuses a provider sign-up without them too)
    if (mustAccept && !accepted) {
      setTickFirst(true)
      return
    }
    setOpening(p.id)
    const failed = await signInWith(p, { requestSignUp: true, inviteCode: code, callbackURL: `/i/${code}`, ...terms.sent, from })
    if (failed) {
      setFormError(failed)
      setOpening(null)
    }
  }

  if (needsCode) return <TwoFactorStep onDone={afterSignIn} onBack={() => { setNeedsCode(false); setPassword('') }} />

  if (error) {
    return (
      <AuthCard title={t('Invite not available')} subtitle={error}>
        <GoHome signedIn={!!user} />
      </AuthCard>
    )
  }
  if (!preview) return <PageBones label={t('Loading the invite')} />

  if (askAge && preview.kind === 'server') {
    return (
      <AuthCard title={preview.server.name} subtitle={t('For people 18 and older.')}>
        <div className="flex justify-center">
          <AgeQuestion server what={preview.server.name} prompt={t('{{server}} is marked 18 and over. Are you 18 or older?', { server: preview.server.name })}
            onAnswered={(adult) => { if (adult) { setAskAge(false); void joinSignedIn() } }} />
        </div>
      </AuthCard>
    )
  }

  const isInstance = preview.kind === 'instance'
  const title = isInstance ? t('Join {{instance}}', { instance: preview.instance.name }) : preview.server.name
  const subtitle = isInstance
    ? t('{{name}} invited you to create an account', { name: preview.inviter.name })
    // An 18+ server signed out (0.10.0): the server says only its name
    : !preview.inviter || preview.server.memberCount === null ? t('For people 18 and older.')
    : t('{{name}} invited you to join · {{count}} members', { name: preview.inviter.name, count: preview.server.memberCount, defaultValue_one: '{{name}} invited you to join · {{count}} member' })

  // A deactivated account opening a server invite: accepting brings the
  // whole account back (1.5).
  if (user?.deactivatedAt && !isInstance) {
    return (
      <AuthCard title={preview.server.name} subtitle={t('{{name}} invited you back to {{server}}', { name: preview.inviter?.name ?? '', server: preview.server.name })}>
        <p className="mb-5 text-center text-sm text-muted">{t('Your account is deactivated. Joining reactivates all of it: every server, role and message, as they were.')}</p>
        <button onClick={() => void reactivateAndJoin()} disabled={busy} className={`${primaryButton} w-full rounded-10`}>
          {busy ? t('Reactivating…') : t('Reactivate and join')}
        </button>
      </AuthCard>
    )
  }

  // Locked down during a raid (4.10): not taking new members right now.
  if (!isInstance && preview.lockedDown && !preview.alreadyMember) {
    return (
      <AuthCard title={preview.server.name} subtitle={t('{{server}} isn’t taking new members right now. Try the link again later.', { server: preview.server.name })}>
        <GoHome signedIn={!!user} />
      </AuthCard>
    )
  }

  // Banned: the invite can't work until the ban is lifted (3.7).
  if (user && !isInstance && preview.banned) {
    return <RemovedCard serverName={preview.server.name} banned reason={preview.banned.reason} expiresAt={preview.banned.expiresAt} />
  }

  // Too new an account (0.9.12): the server asks for older ones, always or for a while after a raid.
  if (user && !isInstance && preview.tooNewUntil && !preview.alreadyMember) {
    const then = dateTimeLong(preview.tooNewUntil)
    return (
      <AuthCard title={t('{{server}} isn’t taking new accounts right now', { server: preview.server.name })}
        subtitle={t('Your account on {{host}} is newer than {{server}} asks for. You can join with this invite after {{date}}.', { host: window.location.hostname, server: preview.server.name, date: then })}>
        <GoHome signedIn />
      </AuthCard>
    )
  }

  if (user) {
    // A host invite opened by a User who has an account (0.9.20): it makes them a Host too, and says so
    const hostToo = !!preview.invite.hostForYou
    const hostNote = hostToo && (
      <p className="mb-4 rounded-10 bg-accent-soft px-3.5 py-2.5 text-[13px] leading-normal text-accent-ink">
        {t('{{name}}’s invite also makes you a Host: you’ll be able to host servers of your own on {{host}}.', { name: (preview.inviter?.name ?? '').trim().split(/\s+/)[0], host: window.location.hostname })}
      </p>
    )
    return (
      <AuthCard title={title} subtitle={subtitle}>
        {isInstance && hostToo ? (
          <>
            {hostNote}
            <button onClick={() => void becomeHost()} disabled={busy} className={`${primaryButton} w-full rounded-10`}>{busy ? t('Just a moment…') : t('Become a Host')}</button>
            <p className="mt-3 text-center text-[13px] text-muted">{t('As {{name}} · a User today', { name: user.name })}</p>
          </>
        ) : isInstance ? (
          <>
            <p className="mb-4 text-center text-sm text-muted">{t("This invite is for creating an account, and you're already signed in as {{name}}.", { name: user.name })}</p>
            <GoHome signedIn />
          </>
        ) : preview.alreadyMember ? (
          <>
            {hostNote}
            <button onClick={joinSignedIn} className={`${primaryButton} w-full rounded-10`}>{hostToo ? t('Become a Host and open') : t("You're already a member · Open")}</button>
          </>
        ) : (
          <>
            {hostNote}
            <button onClick={joinSignedIn} disabled={busy} className={`${primaryButton} w-full rounded-10`}>
              {busy ? t('Joining…') : hostToo ? t('Join and become a Host') : t('Join {{server}}', { server: preview.server.name })}
            </button>
            <p className="mt-3 text-center text-[13px] text-muted">{hostToo ? t('Joining as {{name}} · a User today', { name: user.name }) : t('Joining as {{name}}', { name: user.name })}</p>
          </>
        )}
      </AuthCard>
    )
  }

  const signUp = creating || isInstance
  const submitLabel = isInstance
    ? (busy ? t('Creating account…') : t('Create account'))
    : signUp
      ? (busy ? t('Creating account…') : t('Create account and join'))
      : (busy ? t('Signing in…') : t('Sign in and join'))

  return (
    <AuthCard title={title} subtitle={subtitle}>
      {/* The server asks for older accounts right now (0.9.12): someone with an account can still sign in and join */}
      {!isInstance && preview.newAccountsPaused && (
        <p role="status" className="mb-4 rounded-10 bg-warn/10 px-3.5 py-2.5 text-[13px] leading-normal">
          {t('{{server}} isn’t taking new accounts right now. If you have an account on {{host}}, sign in to join.', { server: preview.server.name, host: window.location.hostname })}
        </p>
      )}
      {/* Instance admin → Access (0.10.0): this invite makes no account here; signing in still joins with it */}
      {!isInstance && preview.noNewAccounts && (
        <p role="status" className="mb-4 rounded-10 bg-warn/10 px-3.5 py-2.5 text-[13px] leading-normal">
          {t('New accounts can’t be made with this invite. If you have an account on {{host}}, sign in to join {{server}}.', { server: preview.server.name, host: window.location.hostname })}
        </p>
      )}
      {preview.invite.grantsHost && (signUp || isInstance) && (
        <p className="mb-4 rounded-10 bg-accent-soft px-3.5 py-2.5 text-[13px] text-accent-ink">
          {t('Your new account will be able to host servers of its own.')}
        </p>
      )}
      {(mustAccept || terms.showsPrivacy) && (signUp || providers.length > 0) && <div className="mb-4">{mustAccept
        ? <AcceptAboutBox checked={accepted} onChange={(on) => { setAccepted(on); if (on) setTickFirst(false) }} privacy={terms.showsPrivacy} />
        : <SignUpTerms terms={terms} />}</div>}
      {providers.length > 0 && (
        <>
          <ProviderButtons providers={providers} onPick={(p) => void pick(p)} busy={opening} />
          {tickFirst && <p role="alert" className="mt-2 text-center text-sm text-danger">{t('Tick the box above first: an account here starts with accepting its rules and terms.')}</p>}
          <p className="mt-2 text-center text-[13px] leading-normal text-muted">
            {isInstance ? t('New here? Your account is made from it.') : t('New here? Your account is made from it and joins {{server}}.', { server: preview.server.name })}
          </p>
          <OrDivider />
        </>
      )}
      <form onSubmit={submit} onFocus={signUp ? check.start : undefined} className="space-y-4">
        {signUp && (
          <div>
            <label htmlFor="invite-name" className={labelClass}>{t('Display name')}</label>
            <input id="invite-name" autoComplete="name" className={inputClass} minLength={2} maxLength={64}
              value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
        )}
        <div>
          <label htmlFor="invite-email" className={labelClass}>{t('Email')}</label>
          <input id="invite-email" type="email" autoComplete="email" placeholder={t('you@example.com')} className={inputClass}
            value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <div className="relative">
          <label htmlFor="invite-password" className={labelClass}>{t('Password')}</label>
          <input id="invite-password" type="password" autoComplete={signUp ? 'new-password' : 'current-password'} className={inputClass}
            minLength={signUp ? 8 : undefined} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} required />
          {/* Forgot? as the sign-in page has it (0103-first-hour): after the field for the keyboard, drawn beside the label;
              the forgotten-password page's sign-in links bring them back to this invite */}
          {!signUp && <Link to={`/forgot-password?next=${encodeURIComponent(`/i/${code}`)}`} className="absolute right-0 top-0 text-[13px] font-semibold text-accent before:absolute before:-inset-x-2 before:-bottom-2 before:top-[-18px] before:content-['']">{t('Forgot?')}</Link>}
          {signUp && <p className="mt-1.5 text-[13px] text-muted">{t('8 to 128 characters.')}</p>}
        </div>
        {signUp && <SignUpCheckRow check={check} />}
        {formError && <p role="alert" className="text-sm text-danger">{formError}</p>}
        <button type="submit" disabled={(busy && !checking) || (signUp && mustAccept && !accepted)} className={`${primaryButton} w-full rounded-10`}>{submitLabel}</button>
      </form>
      {!desktop && !touch && (
        <div className="mt-5 border-t border-line pt-5 text-center">
          <a href={`slandr://${window.location.host}/i/${code}`} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-10 border border-edge text-[15px] font-semibold text-ink hover:bg-hover">
            <Mark size={18} />{t('Open in the Slandr app')}
          </a>
          <p className="mt-2.5 text-[13px] text-muted">{t('The app is for Windows and Linux.')} <a href="https://slandr.dev/app" target="_blank" rel="noreferrer" className="font-semibold text-accent">{t('Get it')}</a></p>
        </div>
      )}
      <p className="mt-6 border-t border-line pt-5 text-center text-sm text-muted">
        {isInstance ? (
          <>{t('Already have an account?')} <Link to="/login" className="font-semibold text-accent">{t('Sign in')}</Link></>
        ) : preview.noNewAccounts && !creating ? null : (
          <>
            {creating ? t('Already have an account?') : t('New here?')}{' '}
            <button type="button" onClick={() => { if (!creating) check.start(); setCreating(!creating); setFormError('') }} className="font-semibold text-accent">
              {creating ? t('Sign in instead') : t('Create an account')}
            </button>
          </>
        )}
      </p>
    </AuthCard>
  )
}

/** Away from an invite that can't be used: your dashboard, or signed out the front page (0.9.19, "Go home" before). */
function GoHome({ signedIn }: { signedIn: boolean }) {
  const { t } = useTranslation()
  return signedIn
    ? <Link to="/home" className={`${secondaryButton} w-full rounded-10`}>{t('Go to {{page}}', { page: t(DASHBOARD) })}</Link>
    : <FrontPageLink className={`${secondaryButton} w-full rounded-10`}>{t('Go to the front page')}</FrontPageLink>
}
