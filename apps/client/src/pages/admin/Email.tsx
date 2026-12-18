import { useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { radioKeys } from '../../components/ui/Choice'
import { Link } from 'react-router-dom'
import { tk, type EmailProposalInfo, type EmailSettingsInfo, type SmtpEncryption } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { useAuthStore } from '../../stores/authStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { ConfirmItsYouDialog } from '../../components/account/Passkeys'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { dateMedium, longDateTime, shortDateTime } from '../../lib/clock'
import { useUnsaved } from '../../lib/leaveGuard'

// (labels and hints translated where drawn; STARTTLS and TLS are the protocols' names, the same in every language)
const ENCRYPTION: { id: SmtpEncryption; label: string; port: number; hint: string }[] = [
  { id: 'starttls', label: 'STARTTLS', port: 587, hint: tk('Usually port 587. Starts plain, then switches to encryption.') },
  { id: 'tls', label: 'TLS', port: 465, hint: tk('Usually port 465. Encrypted from the start.') },
  { id: 'none', label: tk('None'), port: 25, hint: tk('Only for a relay on your own network: passwords are sent unencrypted.') },
]

// Providers (6.5): pick one to fill in the server, port and encryption.
// Their hints are the part people most often get wrong.
// (a provider's label is its name; a username is what's typed, or words about it: those are marked and translated where drawn)
const PROVIDERS: { id: string; label: string; host: string; port: number; encryption: SmtpEncryption; username?: string; hint: string }[] = [
  { id: 'postmark', label: 'Postmark', host: 'smtp.postmarkapp.com', port: 587, encryption: 'starttls', username: tk('Your Server API token'), hint: tk('The username and the password are both your Server API token.') }, // i18n-english: the label, a company's name
  { id: 'resend', label: 'Resend', host: 'smtp.resend.com', port: 587, encryption: 'starttls', username: 'resend', hint: tk('The username is resend and the password is an API key. Verify the Send as domain in Resend first.') }, // i18n-english: the label, a company's name, and the username as typed
  { id: 'ses', label: 'Amazon SES', host: 'email-smtp.us-east-1.amazonaws.com', port: 587, encryption: 'starttls', username: tk('SMTP username from the SES console'), hint: tk('Change us-east-1 to your region. Use SMTP credentials made in the SES console, not your AWS access keys. New accounts only send to verified addresses until you ask for production access.') }, // i18n-english: the label, a company's name
  { id: 'brevo', label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, encryption: 'starttls', username: tk('Your Brevo login'), hint: tk('The password is an SMTP key from SMTP & API in your Brevo settings, not your account password.') }, // i18n-english: the label, a company's name
  { id: 'mailgun', label: 'Mailgun', host: 'smtp.mailgun.org', port: 587, encryption: 'starttls', username: 'postmaster@your-domain', hint: tk('EU accounts use smtp.eu.mailgun.org. Use your sending domain’s SMTP credentials.') }, // i18n-english: the label, a company's name, and the username, an address as typed
  { id: 'gmail', label: 'Gmail', host: 'smtp.gmail.com', port: 587, encryption: 'starttls', username: 'you@gmail.com', hint: tk('Turn on 2-Step Verification and make an app password; your normal password won’t work. Gmail sends about 500 emails a day at most.') }, // i18n-english: the label, a company's name, and the username, an address as typed
  { id: 'fastmail', label: 'Fastmail', host: 'smtp.fastmail.com', port: 465, encryption: 'tls', username: 'you@fastmail.com', hint: tk('Make an app password under Privacy & Security, with SMTP access.') }, // i18n-english: the label, a company's name, and the username, an address as typed
]
// What Send as looks like, as typed
const FROM_EXAMPLE = 'Slandr <no-reply@example.com>' // i18n-english: an address as typed
const providerOf = (host: string) => (host ? PROVIDERS.find((p) => p.host === host)?.id ?? 'other' : null)

const when = shortDateTime

// What the page gets back from every email route: the settings in use, and a mail server waiting for the Creator (0.9.13).
type Answer = { email: EmailSettingsInfo; proposal: EmailProposalInfo | null; sentTo?: string; through?: string }
type Busy = 'save' | 'test' | 'test-proposed' | 'off' | 'approve' | 'refuse' | 'withdraw'

// Confirm it's you (0.9.13): its first sentence says why it is asked (translated where drawn).
const WHY = {
  save: tk('Password reset links travel through the mail server, so changing it asks for your password again.'),
  off: tk('Turning email off changes how people get back into their accounts, so it asks for your password again.'),
  approve: tk('Approving moves password reset links to the new server, so it asks for your password again.'),
}
// An encryption newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20) by its name
const encryptionLabel = (e: SmtpEncryption | null) => { const known = ENCRYPTION.find((x) => x.id === (e ?? 'starttls')); return known ? i18n.t(known.label) : String(e) }

/** /admin/email: outgoing email (6.5). Optional: everything works without it. */
export default function AdminEmail() {
  const { t } = useTranslation('admin')
  const instance = useInstanceStore((s) => s.info)
  const loadInstance = useInstanceStore((s) => s.load)
  const isCreator = useAuthStore((s) => !!s.instance?.isCreator)
  const loadAccess = useAuthStore((s) => s.loadInstanceAccess)
  const [info, setInfo] = useState<EmailSettingsInfo | null>(null)
  const [proposal, setProposal] = useState<EmailProposalInfo | null>(null)
  const [form, setForm] = useState({ host: '', port: '587', encryption: 'starttls' as SmtpEncryption, username: '', password: '', from: '' })
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState<Busy | null>(null)
  // A save, turn-off or approval the server wants proved first (403 CONFIRM_FIRST): asked, then sent again.
  const [confirming, setConfirming] = useState<{ why: string; twoFactor: boolean; retry: () => void } | null>(null)
  const [signInAgain, setSignInAgain] = useState(false)
  // The instance's name, or a stand-in: as a sentence begins ("This instance keeps…"), and inside one ("…, and this
  // instance keeps the mail server it has")
  const name = instance?.name ?? t('This instance')
  const subject = instance?.name ?? t('this instance', { context: 'subject' })
  const [provider, setProvider] = useState<string | null>(null)
  const pickProvider = (id: string) => {
    setProvider(id)
    setStatus(null)
    const p = PROVIDERS.find((x) => x.id === id)
    if (p) setForm((f) => ({ ...f, host: p.host, port: String(p.port), encryption: p.encryption }))
  }
  const preset = PROVIDERS.find((p) => p.id === provider)

  // Turning email on or off changes the public info too (verification goes
  // back to Off with it), and an answered proposal the Creator's count.
  const apply = (answer: Answer) => {
    setInfo(answer.email)
    setProposal(answer.proposal)
    void loadInstance()
    void loadAccess()
  }
  // The form shows the settings in use, never a proposal's (0.9.13): filled on arrival, and again once a save is sent for approval.
  const fill = (email: EmailSettingsInfo) => {
    setProvider(providerOf(email.host ?? ''))
    const next = {
      host: email.host ?? '',
      port: String(email.port ?? 587),
      encryption: email.encryption ?? 'starttls',
      username: email.username ?? '',
      password: '',
      from: email.from ?? `${instance?.name ?? 'Slandr'} <no-reply@${window.location.hostname}>`,
    }
    saved.current = JSON.stringify(next)
    setForm(next)
  }
  // The form as last filled or saved: anything else typed is unsaved, and leaving asks first (0.9.18, 5d), as a save bar does
  const saved = useRef<string | null>(null)
  useUnsaved(saved.current !== null && JSON.stringify(form) !== saved.current)
  const reload = () => api.get<Answer>('/api/instance/email').then((a) => { setInfo(a.email); setProposal(a.proposal) }).catch(() => {})
  useEffect(() => {
    // Only the latest load fills the form (a superseded one would overwrite
    // what's been typed since).
    let current = true
    api.get<Answer>('/api/instance/email').then(({ email, proposal: waiting }) => {
      if (!current) return
      setInfo(email)
      setProposal(waiting)
      fill(email)
    }).catch(() => { if (current) setStatus({ kind: 'error', text: t('Could not load the email settings.') }) })
    return () => { current = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (field: keyof typeof form, value: string) => { setForm((f) => ({ ...f, [field]: value })); setStatus(null) }
  const pickEncryption = (id: SmtpEncryption) => {
    // Move the port along if it was still the usual one for the old choice.
    const usual = ENCRYPTION.find((e) => e.id === form.encryption)?.port
    setForm((f) => ({ ...f, encryption: id, port: String(f.port) === String(usual) ? String(ENCRYPTION.find((e) => e.id === id)!.port) : f.port }))
    setStatus(null)
  }

  const run = async (kind: Busy, fn: () => Promise<Answer>, done: (r: Answer) => string, why?: string) => {
    setBusy(kind)
    setStatus(null)
    try {
      const result = await fn()
      apply(result)
      setForm((f) => { const next = { ...f, password: '' }; if (kind === 'save') saved.current = JSON.stringify(next); return next })
      setStatus({ kind: 'ok', text: done(result) })
    } catch (err) {
      if (why && err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        // Keep what was about to happen, ask, and send the same request again. Cancel leaves everything as it was.
        if (err.body.hasPassword === false) setSignInAgain(true)
        else setConfirming({ why, twoFactor: !!err.body.twoFactor, retry: () => void run(kind, fn, done, why) })
        return
      }
      // A proposal replaced or gone while it was being read: say so, and show what is there now.
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) void reload()
      setStatus({ kind: 'error', text: err instanceof ApiError ? err.message : t('Something went wrong. Try again.') })
    } finally {
      setBusy(null)
    }
  }
  // The saved password is for the server, port, username and encryption it was saved with (0.9.13): change one of
  // them and it is asked for again. The server refuses the save otherwise, before it connects anywhere.
  const passwordAgain = !!info?.passwordSet && form.username.trim() !== '' && (
    form.host.trim().toLowerCase() !== (info.host ?? '').trim().toLowerCase() || Number(form.port) !== info.port
    || form.encryption !== (info.encryption ?? 'starttls') || form.username.trim() !== (info.username ?? ''))
  // What the form would do (0.9.13): a different server, port, encryption, username or Send as address, a password
  // typed, or no server saved yet waits for the Creator when anyone else saves it. The name in Send as alone is at once.
  const addressOf = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase()
  const sameServer = !!info?.host && form.host.trim().toLowerCase() === info.host.trim().toLowerCase() && Number(form.port) === info.port
    && form.encryption === (info.encryption ?? 'starttls') && form.username.trim() === (info.username ?? '')
    && addressOf(form.from) === addressOf(info.from ?? '')
  // (a typed password counts only with a username, as the server reads it)
  const waits = !isCreator && (!sameServer || (!!form.password && !!form.username.trim()))
  const sendAsAlone = sameServer && !form.password && !!info?.enabled && form.from.trim() !== (info?.from ?? '')
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    if (passwordAgain && !form.password) {
      setStatus({ kind: 'error', text: t('Enter the password again: the server, port, username or encryption changed.') })
      document.getElementById('smtp-password')?.focus()
      return
    }
    const before = proposal?.id, wasOn = !!info?.enabled, from = form.from.trim(), alone = sendAsAlone
    void run('save', () => api.put<Answer>('/api/instance/email', { ...form, port: Number(form.port) }), (r) => {
      if (!(r.proposal?.mine && r.proposal.id !== before)) return alone ? t('Saved. Email is sent as {{from}} now.', { from }) : t('Connected and saved. Email is on.')
      fill(r.email)
      return wasOn ? t('Connected. Sent to the Creator for approval. {{instance}} keeps its mail server until then.', { instance: name }) : t('Connected. Sent to the Creator for approval. Email stays off until then.')
    }, WHY.save)
  }
  const testProposed = () => void run('test-proposed', () => api.post<Answer>('/api/instance/email/test', { which: 'proposed' }),
    (r) => t('Test email sent to {{address}} through {{host}}, the proposed server.', { address: r.sentTo, host: r.through }))
  const withdraw = () => void run('withdraw', () => api.delete<Answer>('/api/instance/email/proposal'), () => t('Withdrawn. Nothing changed.'))
  const approve = (p: EmailProposalInfo) => void run('approve', () => api.post<Answer>('/api/instance/email/proposal/approve', { id: p.id }),
    () => t('Approved. Email goes through {{host}} now.', { host: p.host }), WHY.approve)
  const refuse = (p: EmailProposalInfo) => {
    const wasOn = !!info?.enabled
    void run('refuse', () => api.post<Answer>('/api/instance/email/proposal/refuse', { id: p.id }),
      () => (wasOn ? t('Refused. {{instance}} keeps the mail server it had.', { instance: name }) : t('Refused. Email stays off.')))
  }

  const hint = ENCRYPTION.find((e) => e.id === form.encryption)?.hint ?? ''
  return (
    <AdminLayout flow title={t('Email')} subtitle={t('Optional. {{instance}} works without it.', { instance: name })}>
      {/* One column (0.9.13): the form takes the page's width, and what email turns on comes after it */}
      <div className="flex flex-col gap-8">
        <div>
          <div role="status" className={`mb-6 rounded-14 border px-4 py-3.5 ${info?.enabled ? 'border-accent/40 bg-accent-soft' : 'border-line bg-surface'}`}>
            <div className={`text-[15px] font-semibold ${info?.enabled ? 'text-accent-ink' : ''}`}>
              {info?.enabled ? t('Working') : info?.host ? t('Turned off') : t('Not set up')}
            </div>
            <div className="text-[13px] text-muted">
              {info?.enabled
                ? info.lastTestAt ? t('Last test sent {{when}}.', { when: when(info.lastTestAt) }) : t('Send a test email to make sure it arrives.')
                : t('People ask an Admin to reset forgotten passwords.')}
            </div>
          </div>

          {proposal && info && (isCreator
            ? <ProposalToAnswer proposal={proposal} info={info} busy={busy} onApprove={() => approve(proposal)} onRefuse={() => refuse(proposal)} onTest={testProposed} />
            : (
              <div role="status" className="mb-6 rounded-14 border border-line bg-surface px-4 py-3.5">
                <div className="text-[15px] font-semibold">{t('Waiting for the Creator')}</div>
                <div className="mt-0.5 space-y-0.5 text-[13px] leading-normal text-muted">
                  <p>{proposal.mine
                    ? t('You proposed {{host}} on {{date}}.', { host: proposal.host, date: longDateTime(proposal.proposedAt) })
                    : t('{{name}} proposed {{host}} on {{date}}.', { name: proposal.proposedBy.name, host: proposal.host, date: longDateTime(proposal.proposedAt) })}</p>
                  <p>{info.enabled ? t('{{instance}} keeps sending through {{host}} until the Creator approves it.', { instance: name, host: info.host }) : t('Email stays off until the Creator approves it.')}</p>
                  <p>{t('If nobody answers by {{date}}, it is dropped.', { date: dateMedium(proposal.expiresAt) })}</p>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={secondaryButton} disabled={busy !== null} onClick={testProposed}>{busy === 'test-proposed' ? t('Sending…') : t('Test the proposed server')}</button>
                  {proposal.mine && <button type="button" className={secondaryButton} disabled={busy !== null} onClick={withdraw}>{busy === 'withdraw' ? t('Withdrawing…') : t('Withdraw')}</button>}
                </div>
              </div>
            ))}

          <form onSubmit={save}>
            {/* Nothing to type into until the saved settings are in: they'd overwrite it. */}
            <fieldset disabled={!info} className="space-y-4">
            <fieldset>
              <legend className={labelClass}>{t('Provider')}</legend>
              <div className="flex flex-wrap gap-1.5">
                {[...PROVIDERS, { id: 'other', label: t('Other') }].map((p) => (
                  <button type="button" key={p.id} aria-pressed={provider === p.id} onClick={() => pickProvider(p.id)}
                    className={`h-11 rounded-pill border px-3.5 text-sm md:h-9 ${provider === p.id ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-edge font-medium hover:bg-hover'}`}>
                    {p.label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[13px] text-muted">{t('Fills in the server, port and encryption. Pick Other to type them yourself.')}</p>
            </fieldset>
            {preset && (
              <p className="flex gap-2.5 rounded-xl border border-line bg-panel px-3.5 py-3 text-[13px] leading-normal text-ink-soft">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-px shrink-0 text-muted" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.5h.01" /></svg>
                <span><strong>{preset.label}:</strong> {t(preset.hint)}</span>
              </p>
            )}
            <div className="grid grid-cols-[1fr_120px] gap-3">
              <div>
                <label htmlFor="smtp-host" className={labelClass}>{t('Mail server')}</label>
                <input id="smtp-host" className={inputClass} placeholder="smtp.example.com" autoComplete="off"
                  value={form.host} onChange={(e) => set('host', e.target.value)} required />
              </div>
              <div>
                <label htmlFor="smtp-port" className={labelClass}>{t('Port')}</label>
                <input id="smtp-port" className={inputClass} inputMode="numeric" value={form.port}
                  onChange={(e) => set('port', e.target.value.replace(/\D/g, '').slice(0, 5))} required />
              </div>
            </div>
            <fieldset>
              <legend className={labelClass}>{t('Encryption')}</legend>
              {/* Only as wide as its three choices need, not stretched across the form; a phone keeps the full row */}
              <div role="radiogroup" onKeyDown={radioKeys} aria-label={t('Encryption')} className="flex rounded-12 bg-selected p-[3px] md:inline-flex">
                {ENCRYPTION.map((e) => (
                  <button type="button" key={e.id} role="radio" aria-checked={form.encryption === e.id} onClick={() => pickEncryption(e.id)}
                    className={`h-11 flex-1 rounded-9 px-3 text-sm md:h-10 md:min-w-[124px] md:flex-none ${form.encryption === e.id ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>
                    {t(e.label)}
                  </button>
                ))}
              </div>
              <p className={`mt-1.5 text-[13px] ${form.encryption === 'none' ? 'text-danger' : 'text-muted'}`}>{hint ? t(hint) : ''}</p>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="smtp-username" className={labelClass}>{t('Username')}</label>
                <input id="smtp-username" className={inputClass} autoComplete="off" placeholder={preset?.username ? t(preset.username) : t('Often your email address')} value={form.username} onChange={(e) => set('username', e.target.value)} />
              </div>
              <div>
                <label htmlFor="smtp-password" className={labelClass}>{t('Password')}</label>
                <input id="smtp-password" type="password" className={inputClass} autoComplete="new-password"
                  placeholder={info?.passwordSet && !passwordAgain ? t('Saved. Leave blank to keep it') : ''}
                  aria-required={passwordAgain || undefined} aria-describedby={passwordAgain ? 'smtp-password-again' : undefined}
                  value={form.password} onChange={(e) => set('password', e.target.value)} />
                {passwordAgain && <p id="smtp-password-again" className="mt-1.5 text-[13px] text-muted">{t('Needed again: the server, port, username or encryption changed.')}</p>}
              </div>
            </div>
            <div>
              <label htmlFor="smtp-from" className={labelClass}>{t('Send as')}</label>
              <input id="smtp-from" className={inputClass} placeholder={FROM_EXAMPLE} value={form.from} onChange={(e) => set('from', e.target.value)} required />
              <p className="mt-1.5 text-[13px] text-muted">{t('The name and address people see the email come from.')}</p>
              <p className="mt-1 text-[13px] leading-normal text-muted">{t('Add the SPF, DKIM and DMARC records your provider gives you to this address’s domain, or reset emails may land in spam. The Email section of the deployment guide shows how.')}</p>
            </div>

            {!isCreator && (
              <p className="text-[13px] leading-normal text-muted">{t('A new server, port, encryption, username, password or Send as address waits for the Creator’s approval, and {{instance}} keeps the mail server it has until then. A change to the name in Send as alone is saved at once.', { instance: subject })}</p>
            )}
            {status && <p role={status.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${status.kind === 'error' ? 'text-danger' : 'text-accent-ink'}`}>{status.text}</p>}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button type="submit" className={primaryButton} disabled={busy !== null}>{busy === 'save' ? t('Connecting…') : waits ? t('Send for approval') : t('Save')}</button>
              {info?.enabled && (
                <button type="button" className={secondaryButton} disabled={busy !== null}
                  onClick={() => void run('test', () => api.post<Answer>('/api/instance/email/test'),
                    (r) => (r.proposal ? t('Test email sent to {{address}} through {{host}}, the server in use.', { address: r.sentTo, host: r.through }) : t('Test email sent to {{address}}.', { address: r.sentTo })))}>
                  {busy === 'test' ? t('Sending…') : proposal ? t('Test the server in use') : t('Send test email')}
                </button>
              )}
              {info?.enabled && (
                <button type="button" className={`${secondaryButton} !text-danger`} disabled={busy !== null}
                  onClick={() => void run('off', () => api.delete<Answer>('/api/instance/email'),
                    () => (isCreator ? t('Email is off. The settings are kept for next time.') : t('Email is off. The settings are kept for next time. The Creator has been told.')), WHY.off)}>
                  {t('Turn off email')}
                </button>
              )}
            </div>
            {isCreator
              ? <p className="text-[13px] leading-normal text-muted">{t('Saving asks for your password again. You and the address in Send as are told by email first, through the server in use until then.')}</p>
              : proposal && <p className="text-[13px] leading-normal text-muted">{t('Sending another replaces the one that is waiting.')}</p>}
            </fieldset>
          </form>
          {confirming && (
            <ConfirmItsYouDialog why={t(confirming.why)} twoFactor={confirming.twoFactor} onClose={() => setConfirming(null)}
              onConfirmed={() => { const again = confirming.retry; setConfirming(null); again() }} />
          )}
          {signInAgain && (
            <Modal title={t('Sign in again first')} onClose={() => setSignInAgain(false)}>
              <p className="text-sm leading-normal text-muted">{t('Your account has no password, so there is nothing to ask for here. Sign out, sign in again the way you usually do, and come back to this page within 5 minutes.')}</p>
              <div className="mt-5 flex justify-end">
                <button type="button" className={primaryButton} onClick={() => setSignInAgain(false)}>{t('Close')}</button>
              </div>
            </Modal>
          )}
        </div>

        <section aria-labelledby="email-turns-on" className="rounded-14 border border-line bg-surface p-5">
          <h2 id="email-turns-on" className="mb-3 text-[15px] font-semibold">{t('What email turns on')}</h2>
          <ul className="grid gap-x-6 gap-y-3 text-sm leading-normal lg:grid-cols-3">
            <li><Trans t={t}><span className="font-semibold">Password reset links.</span> <span className="text-muted">Without email, people ask an Admin instead.</span></Trans></li>
            <li><Trans t={t}><span className="font-semibold">Email verification.</span> <span className="text-muted">Required on the <Link to="/admin/access" className="font-semibold text-accent">Access</Link> page, or per server.</span></Trans></li>
            <li><Trans t={t}><span className="font-semibold">Changing your email.</span> <span className="text-muted">The new address confirms it first.</span></Trans></li>
          </ul>
        </section>
      </div>
    </AdminLayout>
  )
}

/**
 * The Creator's answer to a proposed mail server (0.9.13): who and when, the server in use and the proposed one side
 * by side (stacked on a phone), what differs said in words, then Approve, Refuse or a test through it.
 */
function ProposalToAnswer({ proposal: p, info, busy, onApprove, onRefuse, onTest }: {
  proposal: EmailProposalInfo; info: EmailSettingsInfo; busy: Busy | null; onApprove: () => void; onRefuse: () => void; onTest: () => void
}) {
  const { t } = useTranslation('admin')
  const none = !info.host
  const noneWord = t('None')
  const rows: { name: string; now: string; proposed: string; changed: boolean }[] = [
    { name: t('Mail server'), now: info.host ?? noneWord, proposed: p.host, changed: (info.host ?? '').toLowerCase() !== p.host.toLowerCase() },
    { name: t('Port'), now: info.port == null ? noneWord : String(info.port), proposed: String(p.port), changed: info.port !== p.port },
    { name: t('Encryption'), now: encryptionLabel(info.encryption), proposed: encryptionLabel(p.encryption), changed: (info.encryption ?? 'starttls') !== p.encryption },
    { name: t('Username'), now: info.username || noneWord, proposed: p.username || noneWord, changed: (info.username ?? '') !== (p.username ?? '') },
    { name: t('Password'), now: info.passwordSet ? t('Saved') : noneWord, proposed: p.passwordKept ? t('Saved') : p.passwordSet ? t('A new one') : noneWord, changed: !p.passwordKept && (p.passwordSet || info.passwordSet !== p.passwordSet) },
    { name: t('Send as'), now: info.from ?? noneWord, proposed: p.from, changed: (info.from ?? '') !== p.from },
  ].map((r) => (none ? { ...r, now: noneWord, changed: true } : r))
  const changed = <span className="ml-2 inline-flex h-5 items-center rounded-pill bg-accent-soft px-2 align-middle text-[11px] font-semibold text-accent-ink">{t('Changed')}</span>
  return (
    <section aria-labelledby="proposal-heading" className="mb-6 rounded-14 border border-accent bg-surface px-4 py-4">
      <h2 id="proposal-heading" className="text-[15px] font-semibold">{t('{{name}} proposed a new mail server', { name: p.proposedBy.name })}</h2>
      <p className="mt-0.5 text-[13px] leading-normal text-muted">{t('Proposed {{date}}. Nothing changes until you approve it. Once you do, password reset links and confirmation links travel through the new server.', { date: longDateTime(p.proposedAt) })}</p>
      <table className="mt-3 hidden w-full table-fixed border-collapse text-sm sm:table">
        <thead>
          <tr className="border-b border-line text-left text-[13px] text-muted">
            <th scope="col" className="w-[28%] py-2 pr-3 font-semibold"><span className="sr-only">{t('Setting')}</span></th>
            <th scope="col" className="py-2 pr-3 font-semibold">{t('In use now')}</th>
            <th scope="col" className="py-2 font-semibold">{t('Proposed')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-b border-line last:border-0">
              <th scope="row" className="py-2 pr-3 text-left font-semibold">{r.name}{r.changed && changed}</th>
              <td className="break-words py-2 pr-3 text-ink-soft">{r.now}</td>
              <td className={`break-words py-2 ${r.changed ? 'font-semibold' : 'text-ink-soft'}`}>{r.proposed}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-3 divide-y divide-line text-sm sm:hidden">
        {rows.map((r) => (
          <div key={r.name} className="py-2">
            <dt className="font-semibold">{r.name}{r.changed && changed}</dt>
            <dd className="break-words text-ink-soft">{t('In use now: {{value}}', { value: r.now })}</dd>
            <dd className={`break-words ${r.changed ? 'font-semibold' : 'text-ink-soft'}`}>{t('Proposed: {{value}}', { value: r.proposed })}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 space-y-1 text-[13px] leading-normal text-muted">
        {!p.toldOldServer && <p>{t('The email about this could not be sent through the server in use, so this page and your notice are the only word of it.')}</p>}
        {!p.proposerStillHolds && <p>{t('{{name}} no longer holds Manage email.', { name: p.proposedBy.name })}</p>}
        <p>{t('If nobody answers by {{date}}, it is dropped.', { date: dateMedium(p.expiresAt) })}</p>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={primaryButton} disabled={busy !== null} onClick={onApprove}>{busy === 'approve' ? t('Connecting…') : t('Approve')}</button>
        <button type="button" className={secondaryButton} disabled={busy !== null} onClick={onRefuse}>{busy === 'refuse' ? t('Refusing…') : t('Refuse')}</button>
        <button type="button" className={secondaryButton} disabled={busy !== null} onClick={onTest}>{busy === 'test-proposed' ? t('Sending…') : t('Test the proposed server')}</button>
      </div>
    </section>
  )
}
