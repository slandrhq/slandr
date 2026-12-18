import { useMemo, useState } from 'react'
import { encode } from 'uqr'
import { useTranslation } from 'react-i18next'
import type { SignInProvider } from '@slandr/shared'
import { authClient, connectProvider } from '../../lib/auth-client'
import { useInstanceStore } from '../../stores/instanceStore'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { ProviderMark } from '../ui/ProviderButtons'

// Phones can't scan their own screen: they get a button that opens the
// authenticator app (otpauth://) and the key to copy instead (5.18).
const onPhone = () => window.matchMedia('(max-width: 767px)').matches

/** An address as a QR code, dark on white whatever the theme: the otpauth:// one here, the instance's on Install the app. */
export function QrCode({ text, size = 176, label }: { text: string; size?: number; label?: string }) {
  const { t } = useTranslation()
  const qr = useMemo(() => encode(text, { ecc: 'M', border: 2 }), [text])
  const path = qr.data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  return (
    <svg role="img" aria-label={label ?? t('QR code for your authenticator app')} width={size} height={size} viewBox={`0 0 ${qr.size} ${qr.size}`}
      shapeRendering="crispEdges" className="block rounded-lg bg-white">
      <path d={path} fill="#23211d" />
    </svg>
  )
}

/** The key inside an otpauth:// address, in groups of four for typing. */
const keyOf = (uri: string) => (new URL(uri).searchParams.get('secret') ?? '').replace(/(.{4})(?=.)/g, '$1 ')

function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
      className="inline-flex h-9 items-center gap-1.5 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover"
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
      {copied ? t('Copied') : label ?? t('Copy')}
    </button>
  )
}

/** The 10 backup codes, with Download and Copy all. */
export function BackupCodes({ codes }: { codes: string[] }) {
  const { t } = useTranslation()
  const instance = useInstanceStore((s) => s.info)
  const text = codes.join('\n')
  const download = () => {
    const blob = new Blob([`${t('Backup codes for {{instance}} ({{host}})', { instance: instance?.name ?? 'Slandr', host: window.location.host })}\n${t('Each works once.')}\n\n${text}\n`], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${window.location.hostname}-backup-codes.txt`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  return (
    <>
      <ol aria-label={t('Backup codes')} className="grid grid-cols-2 gap-x-6 rounded-xl border border-dashed border-faint bg-sidebar px-5 py-3.5 font-mono text-[15px] tracking-wide">
        {codes.map((c) => <li key={c} className="py-1.5">{c}</li>)}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={download} className="inline-flex h-9 items-center gap-1.5 rounded-pill border border-edge px-3.5 text-[13px] font-semibold hover:bg-hover">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
          {t('Download')}
        </button>
        <CopyButton text={text} label={t('Copy all')} />
      </div>
    </>
  )
}

function SavedThem({ onDone, busyLabel }: { onDone: () => void; busyLabel?: string }) {
  const { t } = useTranslation()
  const [saved, setSaved] = useState(false)
  return (
    <>
      <label className="mt-4 flex cursor-pointer items-start gap-3">
        <CheckboxInput checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-0.5" />
        <span>
          <span className="block text-sm font-semibold">{t('I’ve saved them somewhere safe')}</span>
          <span className="block text-[13px] text-muted">{t('You won’t see them again. New ones can be made from Security later.')}</span>
        </span>
      </label>
      <div className="mt-5 flex justify-end">
        <button type="button" disabled={!saved} onClick={onDone} className={primaryButton}>{busyLabel ?? t('Done')}</button>
      </div>
    </>
  )
}

/**
 * Turning on 2FA (5.14): your password, then scan (or open the app on a
 * phone) and type the first code, then save the backup codes.
 */
export function TwoFactorSetupDialog({ onClose, onEnabled }: { onClose: () => void; onEnabled: () => void }) {
  const { t } = useTranslation()
  const instance = useInstanceStore((s) => s.info)
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [password, setPassword] = useState('')
  const [uri, setUri] = useState('')
  const [codes, setCodes] = useState<string[]>([])
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const phone = onPhone()

  const start = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const res = await authClient.twoFactor.enable({ password, issuer: instance?.name ?? 'Slandr' })
    setBusy(false)
    if (res.error) {
      setError(res.error.status === 400 ? t('That isn’t your password.') : res.error.message ?? t('That didn’t work. Try again.'))
      return
    }
    // Better Auth 1.7 says which method it set up; Slandr only asks for an app.
    if (res.data.method !== 'totp') { setError(t('That didn’t work. Try again.')); return }
    setUri(res.data.totpURI)
    setCodes(res.data.backupCodes)
    setStep(2)
  }

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const res = await authClient.twoFactor.verifyTotp({ code: code.replace(/\s+/g, '') })
    setBusy(false)
    if (res.error) {
      setError(t('That code didn’t match. Check the app’s clock is right, and try the newest code.'))
      return
    }
    setStep(3)
    onEnabled()
  }

  const titles = { 1: t('Confirm it’s you'), 2: phone ? t('Add it to your authenticator app') : t('Scan with your authenticator app'), 3: t('Save your backup codes') }
  return (
    // Closing before the last step leaves 2FA off (it needs the first code).
    <Modal title={titles[step]} onClose={onClose} width={step === 2 && !phone ? 540 : 480} typeFirst>
      <p className="-mt-2 mb-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Step {{step}} of {{total}}', { step, total: 3 })}</p>
      {step === 1 && (
        <form onSubmit={start} className="space-y-4">
          <p className="text-sm text-muted">{t('Enter your password to change how you sign in.')}</p>
          <div>
            <label htmlFor="tf-password" className={labelClass}>{t('Password')}</label>
            <input id="tf-password" type="password" autoComplete="current-password" className={inputClass} value={password}
              onChange={(e) => { setPassword(e.target.value); setError('') }} required />
          </div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
            <button type="submit" disabled={busy || !password} className={primaryButton}>{busy ? t('Checking…') : t('Continue')}</button>
          </div>
        </form>
      )}
      {step === 2 && (
        <form onSubmit={confirm} className="space-y-4">
          <p className="text-sm text-muted">{t('Any authenticator app works: the one that came with your phone, or one you trust.')}</p>
          {phone ? (
            <>
              <a href={uri} className={`${primaryButton} w-full rounded-xl`}>{t('Open authenticator app')}</a>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-lg bg-sidebar px-3 py-2.5 text-center font-mono text-sm">{keyOf(uri)}</code>
                <CopyButton text={keyOf(uri).replace(/\s+/g, '')} />
              </div>
            </>
          ) : (
            <div className="flex items-start gap-5">
              <div className="rounded-xl border border-line bg-white p-2"><QrCode text={uri} size={152} /></div>
              <div className="min-w-0 flex-1 text-sm leading-normal text-ink-soft">
                <ol className="mb-3 list-decimal space-y-0.5 pl-4">
                  <li>{t('Open your authenticator app and add an account.')}</li>
                  <li>{t('Scan this code with it.')}</li>
                  <li>{t('Type the 6-digit code it shows.')}</li>
                </ol>
                <p className="text-[13px] text-muted">{t('Can’t scan? Enter this key:')}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <code className="rounded-md bg-sidebar px-2 py-1 font-mono text-[13px] text-ink">{keyOf(uri)}</code>
                  <CopyButton text={keyOf(uri).replace(/\s+/g, '')} />
                </div>
              </div>
            </div>
          )}
          <div>
            <label htmlFor="tf-code" className={labelClass}>{phone ? t('Then type the code it shows') : t('Code from the app')}</label>
            <input id="tf-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456"
              className={`${inputClass} h-[50px] text-center font-mono text-[22px] tracking-[.3em] ${error ? '!border-danger' : ''}`}
              value={code} onChange={(e) => { setCode(e.target.value); setError('') }} aria-invalid={!!error} required />
            {error && <p role="alert" className="mt-2 text-[13px] font-medium text-danger">{error}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
            <button type="submit" disabled={busy || code.replace(/\s+/g, '').length < 6} className={primaryButton}>{busy ? t('Checking…') : t('Turn on 2FA')}</button>
          </div>
        </form>
      )}
      {step === 3 && (
        <>
          <p className="mb-4 text-sm text-muted">{t('If you lose your phone, each of these signs you in once. Keep them somewhere other than your phone.')}</p>
          <BackupCodes codes={codes} />
          <SavedThem onDone={onClose} />
        </>
      )}
    </Modal>
  )
}

/** New backup codes (the old ones stop working): your password, then the codes. */
export function NewBackupCodesDialog({ onClose, onMade }: { onClose: () => void; onMade: () => void }) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  // A code as well (0.10.0): asked for when the server says so (CODE_NEEDED), not right after a sign-in with one
  const [code, setCode] = useState<string | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const make = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const res = await authClient.twoFactor.generateBackupCodes({ password, ...(code && { code: code.replace(/\s+/g, '') }) })
    setBusy(false)
    if (res.error) {
      const said = (res.error as { code?: string }).code
      if (said === 'CODE_NEEDED') setCode((c) => c ?? '')
      setError(said === 'CODE_NEEDED' || said === 'INVALID_CODE' || said === 'TOO_MANY_CODES' || said === 'TOO_MANY_PASSWORDS' ? res.error.message ?? t('That didn’t work. Try again.')
        : res.error.status === 400 ? t('That isn’t your password.') : res.error.message ?? t('That didn’t work. Try again.'))
      return
    }
    setCodes(res.data.backupCodes)
    onMade()
  }
  return (
    <Modal title={codes ? t('Your new backup codes') : t('New backup codes')} onClose={onClose} typeFirst>
      {codes ? (
        <>
          <p className="mb-4 text-sm text-muted">{t('Your old codes no longer work. Each of these signs you in once.')}</p>
          <BackupCodes codes={codes} />
          <SavedThem onDone={onClose} />
        </>
      ) : (
        <form onSubmit={make} className="space-y-4">
          <p className="text-sm text-muted">{t('Makes 10 new codes. The ones you have now stop working.')}</p>
          <div>
            <label htmlFor="bc-password" className={labelClass}>{t('Password')}</label>
            <input id="bc-password" type="password" autoComplete="current-password" className={inputClass} value={password}
              onChange={(e) => { setPassword(e.target.value); setError('') }} required />
          </div>
          {code !== null && (
            <div>
              <label htmlFor="bc-code" className={labelClass}>{t('Code from your authenticator app')}</label>
              <input id="bc-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" autoFocus
                className={`${inputClass} text-center font-mono text-xl tracking-[.3em]`}
                value={code} onChange={(e) => { setCode(e.target.value); setError('') }} required />
            </div>
          )}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
            <button type="submit" disabled={busy || !password || code === ''} className={primaryButton}>{busy ? t('Making…') : t('Make new codes')}</button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/**
 * Connecting a provider (5.15): confirm it's you (password, and code with
 * 2FA), then the provider asks you to allow this instance and sends you
 * back here. An account with no password has nothing more to prove.
 */
export function ConnectDialog({ provider, hasPassword, twoFactor, onClose }: {
  provider: SignInProvider
  hasPassword: boolean
  twoFactor: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const instance = useInstanceStore((s) => s.info)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<{ field: 'password' | 'code' | null; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const failed = await connectProvider(provider, hasPassword ? { password, ...(twoFactor && { code: code.replace(/\s+/g, '') }) } : {})
    if (failed) {
      setBusy(false)
      setError({
        field: failed.code === 'INVALID_PASSWORD' ? 'password' : failed.code === 'INVALID_CODE' ? 'code' : null,
        text: failed.code === 'INVALID_PASSWORD' ? t('That isn’t your password.') : failed.message,
      })
    }
  }
  return (
    <Modal title={t('Connect {{provider}}', { provider: provider.name })} onClose={onClose} typeFirst>
      <form onSubmit={go} className="space-y-4">
        <div className="-mt-1 flex items-center gap-3 text-sm leading-normal text-muted">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sidebar"><ProviderMark provider={provider} size={22} /></span>
          <span>{hasPassword
            ? t('First, confirm it’s you. Then {{provider}} asks you to allow {{instance}}, and you come back here.', { provider: provider.name, instance: instance?.name ?? t('this instance') })
            : t('Then {{provider}} asks you to allow {{instance}}, and you come back here.', { provider: provider.name, instance: instance?.name ?? t('this instance') })}</span>
        </div>
        {hasPassword && (
          <div>
            <label htmlFor="connect-pass" className={labelClass}>{t('Password')}</label>
            <input id="connect-pass" type="password" autoComplete="current-password" className={`${inputClass} ${error?.field === 'password' ? '!border-danger' : ''}`}
              value={password} onChange={(e) => { setPassword(e.target.value); setError(null) }} required />
          </div>
        )}
        {hasPassword && twoFactor && (
          <div>
            <label htmlFor="connect-code" className={labelClass}>{t('Code from your authenticator app')}</label>
            <input id="connect-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456"
              className={`${inputClass} text-center font-mono text-xl tracking-[.3em] ${error?.field === 'code' ? '!border-danger' : ''}`}
              value={code} onChange={(e) => { setCode(e.target.value); setError(null) }} required />
          </div>
        )}
        {twoFactor && (
          <p role="note" className="rounded-10 bg-sidebar px-3.5 py-2.5 text-[13px] leading-normal text-ink-soft">
            {t('Signing in with {{provider}} skips your 2FA code here. Turn on 2FA at {{provider}} too.', { provider: provider.name })}
          </p>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error.text}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy} className={primaryButton}>{busy ? t('Opening {{provider}}…', { provider: provider.name }) : t('Continue to {{provider}}', { provider: provider.name })}</button>
        </div>
      </form>
    </Modal>
  )
}
