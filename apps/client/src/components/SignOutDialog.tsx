import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { forgetAll, holdsDevice } from '../lib/e2ee/store'
import { useAuthStore } from '../stores/authStore'
import { useE2eeStore } from '../stores/e2eeStore'
import { Modal, primaryButton, secondaryButton } from './ui/Modal'

/** Sign out's dialog (0.10.0 E2-5, S82): asked for from the account menu, the phone's sheet */
export const useSignOut = create<{ open: boolean; show: () => void; hide: () => void }>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}))

/**
 * Sign out, from the account menu: one press where this browser keeps no encryption keys for the account; where it does
 * (an earlier version's, kept for the version that brings encrypted messages back), a small dialog first, with "Also
 * remove this device's encryption keys" (unticked, decision E-D7; 1.0.0, decision D3: it deletes them from this browser only).
 */
export async function askSignOut() {
  const { user, logout } = useAuthStore.getState()
  if (user && (await holdsDevice(user.id))) useSignOut.getState().show()
  else await logout()
}

function SignOutDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuthStore((s) => s.user?.id)
  const logout = useAuthStore((s) => s.logout)
  // (1.0.0: a recovery key this browser made and its person never saved: deleting the keys deletes its only copy)
  const onlyCopy = useE2eeStore((s) => s.here.recovery)
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState(false)
  const signOut = async () => {
    setBusy(true)
    // Ticked: this browser's records for the account deleted (1.0.0: from this browser only; the instance's list of the
    // account's devices isn't changed), then signing out as without the box
    if (remove && userId) await useE2eeStore.getState().leaveHere(userId).catch(() => {})
    onClose()
    await logout()
    // (once more, after the page has let go of everything: a conversation's state saved in the moment between is gone too)
    if (remove && userId) await forgetAll(userId).catch(() => {})
  }
  return (
    <Modal title={t('Sign out')} onClose={onClose}>
      <label className="flex cursor-pointer items-start gap-3 rounded-14 border border-line p-3.5">
        <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={remove} disabled={busy} onChange={(e) => setRemove(e.target.checked)} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Also remove this device’s encryption keys')}</span>
          <span className="block text-[13px] leading-snug text-muted">{t('For a shared or public computer. The keys this browser keeps for your earlier encrypted messages are deleted from it.')}</span>
        </span>
      </label>
      {remove && onlyCopy && (
        <p role="note" className="mt-3 rounded-12 bg-warn/10 px-3.5 py-3 text-sm leading-relaxed text-ink">
          {t('This browser keeps the only copy of a recovery key that was never saved. Removing its keys deletes that key too, and with it a way to open your earlier encrypted messages when they come back.')}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>{t('Cancel')}</button>
        <button type="button" className={primaryButton} onClick={() => void signOut()} disabled={busy}>{t('Sign out')}</button>
      </div>
    </Modal>
  )
}

/** The dialog, wherever it was asked for: drawn once, over the app */
export function SignOutHost() {
  const open = useSignOut((s) => s.open)
  const hide = useSignOut((s) => s.hide)
  const signedIn = useAuthStore((s) => !!s.user)
  return open && signedIn ? <SignOutDialog onClose={hide} /> : null
}
