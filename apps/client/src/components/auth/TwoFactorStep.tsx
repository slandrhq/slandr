import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { authClient } from '../../lib/auth-client'
import { useInstanceStore } from '../../stores/instanceStore'
import type { AuthUser } from '../../stores/authStore'
import { AuthCard } from '../ui/AuthCard'
import { CheckboxInput } from '../ui/Checkbox'
import { inputClass, labelClass, primaryButton } from '../ui/Modal'

// What went wrong with a code, in words (marked for the catalog, translated where it's said).
const CODE_ERRORS: Record<string, string> = {
  INVALID_CODE: tk('That code didn’t work. Codes change every 30 seconds, so try the newest one.'),
  INVALID_BACKUP_CODE: tk('That backup code doesn’t work. It may have been used already.'),
  TOO_MANY_CODES: tk('Too many wrong codes. Wait 15 minutes, then try again.'),
  ACCOUNT_TEMPORARILY_LOCKED: tk('Too many wrong codes. Wait 15 minutes, then try again.'),
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: tk('Too many wrong codes for this sign-in. Go back and sign in again.'),
}

/**
 * The step after the password when 2FA is on (1.7): a code from the
 * authenticator app, or a backup code, and "Don't ask again on this device
 * for 30 days". `note` adds a line (connecting a provider says what that
 * means for this code).
 */
export function TwoFactorStep({ onDone, onBack, note }: {
  onDone: (user: AuthUser) => void | Promise<void>
  onBack: () => void
  note?: ReactNode
}) {
  const { t } = useTranslation()
  const instance = useInstanceStore((s) => s.info)
  const [backup, setBackup] = useState(false)
  const [code, setCode] = useState('')
  const [trust, setTrust] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const clean = backup ? code.trim().toLowerCase() : code.replace(/\s+/g, '')
    const res = backup
      ? await authClient.twoFactor.verifyBackupCode({ code: clean, trustDevice: trust })
      : await authClient.twoFactor.verifyTotp({ code: clean, trustDevice: trust })
    if (res.error) {
      const errCode = (res.error as { code?: string }).code ?? ''
      setBusy(false)
      if (errCode === 'INVALID_TWO_FACTOR_COOKIE') {
        setError(t('That took too long. Go back and sign in again.'))
        return
      }
      const known = Object.prototype.hasOwnProperty.call(CODE_ERRORS, errCode) ? CODE_ERRORS[errCode] : null
      setError(known ? t(known) : res.error.message ?? t('That didn’t work. Try again.'))
      return
    }
    await onDone(res.data!.user as AuthUser)
  }

  const switchKind = () => {
    setBackup(!backup)
    setCode('')
    setError('')
  }

  return (
    <AuthCard
      title={backup ? t('Use a backup code') : t('Enter your code')}
      subtitle={backup
        ? t('One of the 10 codes you saved when you turned on 2FA. Each works once.')
        : t('Open your authenticator app and enter the code it shows for {{instance}}.', { instance: instance?.name ?? 'Slandr' })}
    >
      {note}
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="two-factor-code" className={labelClass}>{backup ? t('Backup code') : t('6-digit code')}</label>
          <input
            id="two-factor-code"
            key={backup ? 'backup' : 'app'}
            autoFocus
            inputMode={backup ? 'text' : 'numeric'}
            autoComplete={backup ? 'off' : 'one-time-code'}
            maxLength={backup ? 11 : 7}
            placeholder={backup ? 'xxxxx-xxxxx' : '123456'}
            aria-invalid={!!error}
            aria-describedby={error ? 'two-factor-error' : undefined}
            className={`${inputClass} h-14 text-center font-mono !text-2xl tracking-[.3em] ${error ? '!border-danger' : ''}`}
            value={code}
            onChange={(e) => { setCode(e.target.value); setError('') }}
            required
          />
          {error && <p id="two-factor-error" role="alert" className="mt-2 text-[13px] font-medium text-danger">{error}</p>}
        </div>
        <label className="flex cursor-pointer items-start gap-3 py-1">
          <CheckboxInput checked={trust} onChange={(e) => setTrust(e.target.checked)} className="mt-0.5" />
          <span>
            <span className="block text-sm font-semibold">{t('Don’t ask again on this device for 30 days')}</span>
            <span className="block text-[13px] text-muted">{t('Only on a device that is yours.')}</span>
          </span>
        </label>
        <button type="submit" disabled={busy || !code.trim()} className={`${primaryButton} w-full rounded-10`}>
          {busy ? t('Checking…') : t('Verify')}
        </button>
      </form>
      <div className="mt-3 text-center">
        <button type="button" onClick={switchKind} className="h-10 text-sm font-semibold text-accent">
          {backup ? t('Use your authenticator app instead') : t('Use a backup code instead')}
        </button>
      </div>
      <div className="mt-3 border-t border-line pt-4 text-center text-[13px] leading-normal text-muted">
        {t('Lost your phone and your backup codes? Ask an Admin of {{instance}} to turn off 2FA for you.', { instance: instance?.name ?? t('this instance') })}
        <button type="button" onClick={onBack} className="mt-1.5 block w-full font-semibold text-accent">{t('Back to sign in')}</button>
      </div>
    </AuthCard>
  )
}
