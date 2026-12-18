import { useEffect, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { CUSTOM_STATUS_MAX, liveStatus, type CustomStatus } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useAuthStore } from '../../stores/authStore'
import { useStatusDialog } from '../../stores/statusDialog'
import { Modal, secondaryButton } from '../ui/Modal'
import { EMOJI_PICKER, EmojiPicker } from '../chat/EmojiPicker'
import { placeBeside } from '../../lib/keepInside'
import { unitWords, weekdayTime } from '../../lib/clock'

/** Your own custom status, from your session (null when there's none or it ran out). */
export function useMyStatus(): CustomStatus | null {
  const user = useAuthStore((s) => s.user)
  const [, tick] = useState(0)
  const status = liveStatus(user ? { emoji: user.statusEmoji ?? null, text: user.statusText ?? '', expiresAt: user.statusExpiresAt ?? null } : null)
  // Re-check when it runs out, so it disappears on time.
  useEffect(() => {
    if (!status?.expiresAt) return
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, new Date(status.expiresAt).getTime() - Date.now()) + 500)
    return () => clearTimeout(timer)
  }, [status?.expiresAt])
  return status
}

/** A custom status on one line: its emoji and words. */
export function StatusLine({ status, className = '' }: { status: CustomStatus | null | undefined; className?: string }) {
  const live = liveStatus(status)
  if (!live) return null
  return (
    <span className={`block truncate ${className}`}>
      {live.emoji && <span className="mr-1">{live.emoji}</span>}{live.text}
    </span>
  )
}

/** "Clears in 3 hours", "Clears at 5:00 PM" or "Until you clear it". */
export function clearsIn(status: CustomStatus) {
  if (!status.expiresAt) return i18n.t('Until you clear it')
  const ms = new Date(status.expiresAt).getTime() - Date.now()
  if (ms < 3_600_000) return i18n.t('Clears in {{length}}', { length: unitWords(Math.max(1, Math.round(ms / 60_000)), 'minute') })
  if (ms < 12 * 3_600_000) return i18n.t('Clears in {{length}}', { length: unitWords(Math.round(ms / 3_600_000), 'hour') })
  return i18n.t('Clears {{when}}', { when: weekdayTime(status.expiresAt) })
}

// Each choice's words, said as they're drawn (lengths of time in the app's language)
const CLEAR_AFTER = [
  { id: '30m', label: () => unitWords(30, 'minute'), at: () => new Date(Date.now() + 30 * 60_000) },
  { id: '1h', label: () => unitWords(1, 'hour'), at: () => new Date(Date.now() + 3_600_000) },
  { id: '4h', label: () => unitWords(4, 'hour'), at: () => new Date(Date.now() + 4 * 3_600_000) },
  { id: 'today', label: () => i18n.t('Today'), at: () => { const d = new Date(); d.setHours(23, 59, 59, 0); return d } },
  { id: 'never', label: () => i18n.t('Never'), at: () => null },
] as const
type ClearAfter = (typeof CLEAR_AFTER)[number]['id']

/** Set a status (0.7.7): an emoji, up to 128 characters, and when it clears. */
export function SetStatusDialog() {
  const { t } = useTranslation()
  const { open, setOpen } = useStatusDialog()
  const current = useMyStatus()
  const updateUser = useAuthStore((s) => s.updateUser)
  const [emoji, setEmoji] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [after, setAfter] = useState<ClearAfter>('4h')
  const [picking, setPicking] = useState(false)
  // Where the emoji picker goes: by its button, inside the window.
  const [place, setPlace] = useState({ left: 0, top: 0, width: 0 })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setEmoji(current?.emoji ?? null); setText(current?.text ?? ''); setAfter(current && !current.expiresAt ? 'never' : '4h'); setError(''); setPicking(false)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null
  const close = () => setOpen(false)

  const save = async () => {
    if (!emoji && !text.trim()) return setError(t('Write something, or choose an emoji.'))
    setBusy(true)
    try {
      const expiresAt = CLEAR_AFTER.find((c) => c.id === after)!.at()?.toISOString() ?? null
      const { customStatus } = await api.put<{ customStatus: CustomStatus }>('/api/users/me/custom-status', { emoji, text: text.trim(), expiresAt })
      updateUser({ statusEmoji: customStatus.emoji, statusText: customStatus.text, statusExpiresAt: customStatus.expiresAt })
      close()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally { setBusy(false) }
  }
  const clear = async () => {
    setBusy(true)
    try {
      await api.delete('/api/users/me/custom-status')
      updateUser({ statusEmoji: null, statusText: null, statusExpiresAt: null })
      close()
    } catch { setError(t('That didn’t clear. Try again.')) } finally { setBusy(false) }
  }

  return (
    <Modal title={t('Set a status')} onClose={close} width={540} typeFirst>
      <div className="relative flex gap-2.5">
        <button type="button" onClick={(e) => { setPlace(placeBeside(e.currentTarget.getBoundingClientRect(), EMOJI_PICKER, 8)); setPicking(!picking) }} aria-expanded={picking} aria-label={emoji ? t('Emoji: {{emoji}}. Change it', { emoji }) : t('Choose an emoji')}
          className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-xl border border-edge bg-surface text-[26px] hover:bg-hover">
          {emoji ?? <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></svg>}
        </button>
        <label htmlFor="custom-status" className="sr-only">{t('Status')}</label>
        <input id="custom-status" value={text} maxLength={CUSTOM_STATUS_MAX} placeholder={t('What are you up to?')} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
          className="h-[52px] min-w-0 flex-1 rounded-xl border border-edge bg-surface px-3.5 text-base focus:border-accent" />
        {picking && (
          <div className="fixed z-[60]" style={place}>
            <EmojiPicker label={t('Status emoji')} onPick={(e) => { setEmoji(e); setPicking(false) }} className="!w-full !max-w-none shadow-lift-1" />
          </div>
        )}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-muted">
        {emoji ? <button type="button" onClick={() => setEmoji(null)} className="hover:text-ink">{t('Remove the emoji')}</button> : <span />}
        <span>{t('{{used, number}} of {{max, number}}', { used: text.length, max: CUSTOM_STATUS_MAX })}</span>
      </div>
      <div role="radiogroup" aria-labelledby="clear-after" className="mt-5">
        <div id="clear-after" className="mb-2 text-sm font-semibold">{t('Clear it after')}</div>
        <div className="flex flex-wrap gap-2">
          {CLEAR_AFTER.map((c) => (
            <button key={c.id} type="button" role="radio" aria-checked={after === c.id} onClick={() => setAfter(c.id)}
              className={`h-11 rounded-pill border px-4 text-sm font-semibold md:h-10 ${after === c.id ? 'border-accent bg-accent-soft text-accent-ink' : 'border-edge hover:bg-hover'}`}>{c.label()}</button>
          ))}
        </div>
      </div>
      <p className="mt-5 text-[13px] leading-relaxed text-muted">{t('Shown on your profile card, in members lists and in direct messages. Invisible hides it with the rest of your presence.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        {current && <button type="button" onClick={() => void clear()} disabled={busy} className="h-11 px-1 text-sm font-semibold text-danger">{t('Clear status')}</button>}
        <span className="flex-1" />
        <button type="button" onClick={close} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" onClick={() => void save()} disabled={busy} className="inline-flex h-11 items-center rounded-pill bg-accent px-6 text-[15px] font-semibold text-on-accent disabled:opacity-60">{t('Save')}</button>
      </div>
    </Modal>
  )
}
