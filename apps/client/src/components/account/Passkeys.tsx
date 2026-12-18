import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { authClient, authWords } from '../../lib/auth-client'
import { timeAgo, useMinute } from '../../lib/time'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'

interface Passkey { id: string; name: string | null; createdAt: string | null; deviceType: string; backedUp: boolean }

export const PasskeyIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="9" cy="8" r="4" /><path d="M2 21c0-3.9 3.1-7 7-7 1.4 0 2.7.4 3.8 1.1" /><circle cx="18" cy="15" r="2.5" /><path d="M18 17.5V22M18 20h2" />
  </svg>
)

// A name to tell this device's passkey apart later: "Firefox on Linux".
function deviceName() {
  const ua = navigator.userAgent
  // (browsers' and systems' names stay as they are)
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : i18n.t('Browser') // i18n-english: names
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null // i18n-english: names
  return os ? i18n.t('{{browser}} on {{system}}', { browser, system: os }) : i18n.t('{{browser}} on this device', { browser })
}

/**
 * Confirm it's you (before adding a passkey, or changing the mail server):
 * your password, and your code when 2FA is on. Counts for 5 minutes. `why`
 * is its first sentence: what is being asked for.
 */
export function ConfirmItsYouDialog({ twoFactor, onConfirmed, onClose, why }: {
  twoFactor: boolean; onConfirmed: () => void; onClose: () => void; why?: string
}) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.post('/api/users/me/reauth', { password, ...(twoFactor && { code: code.replace(/\s+/g, '') }) })
      onConfirmed()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    }
  }
  return (
    <Modal title={t('Confirm it’s you')} onClose={onClose} typeFirst>
      <form onSubmit={go} className="space-y-4">
        <p className="text-sm text-muted">{why ?? t('Adding a passkey adds a way into your account.')}</p>
        <div>
          <label htmlFor="reauth-password" className={labelClass}>{t('Password')}</label>
          <input id="reauth-password" type="password" autoComplete="current-password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        {twoFactor && (
          <div>
            <label htmlFor="reauth-code" className={labelClass}>{t('Code from your authenticator app')}</label>
            <input id="reauth-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456"
              className={`${inputClass} text-center font-mono text-xl tracking-[.3em]`} value={code} onChange={(e) => setCode(e.target.value)} required />
          </div>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy} className={primaryButton}>{busy ? t('Checking…') : t('Continue')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Passkeys in Security (5.16): sign in with your fingerprint, face or device PIN. */
export function PasskeysSection({ hasPassword, twoFactor }: { hasPassword: boolean; twoFactor: boolean }) {
  const { t } = useTranslation()
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const [list, setList] = useState<Passkey[] | null>(null)
  const [adding, setAdding] = useState<null | 'name' | 'confirm'>(null)
  const [name, setName] = useState(deviceName())
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const supported = typeof window !== 'undefined' && !!window.PublicKeyCredential

  const load = useCallback(() => {
    api.get<Passkey[]>('/api/auth/passkey/list-user-passkeys').then(setList).catch(() => setList([]))
  }, [])
  useEffect(load, [load])

  const add = async () => {
    setBusy(true)
    setError('')
    const res = await authClient.passkey.addPasskey({ name: name.trim() || deviceName() })
    setBusy(false)
    if (res?.error) {
      const code = (res.error as { code?: string }).code
      if (code === 'CONFIRM_FIRST') { setAdding('confirm'); return }
      if (code === 'ERROR_CEREMONY_ABORTED') return
      setError(code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' ? t('This device already has a passkey for your account.') : authWords(res.error, t('The passkey wasn’t added.')))
      return
    }
    setAdding(null)
    load()
  }
  const remove = async (p: Passkey) => {
    await api.post('/api/auth/passkey/delete-passkey', { id: p.id }).catch(() => setError(t('It couldn’t be removed.')))
    load()
  }
  const rename = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!renaming) return
    await api.post('/api/auth/passkey/update-passkey', { id: renaming.id, name: renaming.name.trim() }).catch(() => setError(t('It couldn’t be renamed.')))
    setRenaming(null)
    load()
  }

  return (
    <section aria-labelledby="sec-passkeys" className="mb-9">
      <h2 id="sec-passkeys" className="mb-1 font-display text-[22px] font-semibold">{t('Passkeys')}</h2>
      <p className="mb-3.5 text-sm leading-normal text-muted">{t('Sign in with your fingerprint, face or device PIN instead of a password. A passkey can’t be phished or guessed, so it doesn’t ask for a 2FA code.')}</p>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <ul className="divide-y divide-line border-y border-line">
        {list?.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3.5 py-3.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-sidebar text-ink-soft"><PasskeyIcon /></span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold">{p.name || t('Passkey')}</div>
              <div className="text-[13px] text-muted">{p.createdAt ? t('Added {{when}}', { when: timeAgo(p.createdAt) }) : t('Added')}{p.backedUp ? ` · ${t('synced')}` : ''}</div>
            </div>
            <button type="button" onClick={() => setRenaming({ id: p.id, name: p.name ?? '' })} className="inline-flex h-11 items-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">{t('Rename')}</button>
            <button type="button" onClick={() => void remove(p)} className="inline-flex h-11 items-center rounded-pill border border-danger-line px-4 text-sm font-semibold text-danger-ink hover:bg-danger-soft md:h-10">{t('Remove')}</button>
          </li>
        ))}
        <li>
          {/* A row you press: its words start where the rows above do, and its fill and bar reach 10 px past them (MembersPanel's way) */}
          <button type="button" disabled={!supported} onClick={() => setAdding('name')}
            className="-mx-2.5 flex h-14 w-[calc(100%+20px)] items-center gap-2.5 rounded-10 px-2.5 text-sm font-semibold text-accent row-bar hover:bg-hover disabled:text-muted">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {supported ? t('Add a passkey') : t('This browser can’t make passkeys')}
          </button>
        </li>
      </ul>
      {adding === 'name' && (
        <Modal title={t('Add a passkey')} onClose={() => setAdding(null)}>
          <form onSubmit={(e) => { e.preventDefault(); void add() }} className="space-y-4">
            <p className="text-sm leading-normal text-muted">{t('Your browser asks you to confirm with your fingerprint, face or PIN, and saves the passkey on this device or in your password manager.')}</p>
            <div>
              <label htmlFor="passkey-name" className={labelClass}>{t('Name it, to tell it apart later')}</label>
              <input id="passkey-name" className={inputClass} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAdding(null)} className={secondaryButton}>{t('Cancel')}</button>
              <button type="submit" disabled={busy} className={primaryButton}>{busy ? t('Follow your browser…') : t('Continue')}</button>
            </div>
          </form>
        </Modal>
      )}
      {adding === 'confirm' && hasPassword && (
        <ConfirmItsYouDialog twoFactor={twoFactor} onClose={() => setAdding(null)} onConfirmed={() => setAdding('name')} />
      )}
      {renaming && (
        <Modal title={t('Rename passkey')} onClose={() => setRenaming(null)}>
          <form onSubmit={rename} className="space-y-4">
            <input aria-label={t('Passkey name')} className={inputClass} maxLength={60} value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} autoFocus />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRenaming(null)} className={secondaryButton}>{t('Cancel')}</button>
              <button type="submit" className={primaryButton}>{t('Save')}</button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
